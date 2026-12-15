import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';
import { isExcludedDuplicateOrMismatch } from './issueFilters';

const viteEnv: Record<string, string | undefined> = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {};
const procEnv: Record<string, string | undefined> = typeof process !== 'undefined' && process.env ? process.env : {};
const supabaseUrl = String(viteEnv.VITE_SUPABASE_URL ?? procEnv.VITE_SUPABASE_URL ?? '');
const supabaseAnonKey = String(viteEnv.VITE_SUPABASE_ANON_KEY ?? procEnv.VITE_SUPABASE_ANON_KEY ?? '');

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

type ErrorEventSource = 'BROWSER' | 'API' | 'DATABASE';
type ErrorEventSeverity = 'WARNING' | 'ERROR';

type ApplicationErrorEvent = {
  id: string;
  occurred_at: string;
  source: ErrorEventSource;
  severity: ErrorEventSeverity;
  error_code: string | null;
  message: string;
  route: string | null;
  http_method: string | null;
  http_status: number | null;
};

const errorQueueKey = 'p2g_application_error_queue_v1';
const nativeFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;
let pendingErrors: ApplicationErrorEvent[] = [];
let flushInProgress: Promise<void> | null = null;
let errorHandlersInstalled = false;

function isApplicationErrorEndpoint(url: URL): boolean {
  return url.pathname.endsWith('/application_error_events');
}

function getRequestUrl(input: RequestInfo | URL): URL | null {
  try {
    const rawUrl = input instanceof Request ? input.url : String(input);
    return new URL(rawUrl, typeof window === 'undefined' ? 'http://localhost' : window.location.origin);
  } catch {
    return null;
  }
}

function isTrackedRequest(url: URL): boolean {
  if (isApplicationErrorEndpoint(url)) return false;
  if (typeof window !== 'undefined' && url.origin === window.location.origin && url.pathname.startsWith('/api/')) return true;
  if (!supabaseUrl) return false;
  try {
    return url.origin === new URL(supabaseUrl).origin && url.pathname.startsWith('/rest/v1/');
  } catch {
    return false;
  }
}

function sanitizeErrorText(value: unknown, maxLength = 1000): string {
  return String(value ?? 'Unknown application error')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/(password|secret|token|api[_-]?key)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[redacted]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted email]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '[redacted id]')
    .slice(0, maxLength);
}

function createEventId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const random = Math.random() * 16 | 0;
    return (character === 'x' ? random : (random & 0x3) | 0x8).toString(16);
  });
}

function readErrorQueue(): ApplicationErrorEvent[] {
  if (typeof window === 'undefined') return pendingErrors;
  try {
    const stored = JSON.parse(window.localStorage.getItem(errorQueueKey) || '[]');
    return Array.isArray(stored) ? stored : [];
  } catch {
    return pendingErrors;
  }
}

function writeErrorQueue(events: ApplicationErrorEvent[]): void {
  pendingErrors = events;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(errorQueueKey, JSON.stringify(events));
  } catch (error) {
    console.warn('Application error queue could not be saved locally.', error);
  }
}

async function flushApplicationErrorQueue(): Promise<void> {
  if (!supabase || flushInProgress) return flushInProgress ?? Promise.resolve();
  flushInProgress = (async () => {
    try {
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw sessionError;
      if (!data.session || !data.session.user.id) return;
      const queue = readErrorQueue();
      if (queue.length === 0) return;

      const batch = queue.slice(0, 100).map(event => ({ ...event, actor_id: data.session!.user.id }));
      const { error } = await supabase.from('application_error_events').upsert(batch, {
        onConflict: 'id',
        ignoreDuplicates: true,
      });
      if (error) throw error;
      writeErrorQueue(queue.slice(batch.length));
    } catch (error) {
      console.warn('Could not persist application error events; they remain queued for retry.', error);
    } finally {
      flushInProgress = null;
    }
  })();
  return flushInProgress;
}

export function captureApplicationError(input: {
  source: ErrorEventSource;
  severity?: ErrorEventSeverity;
  code?: string | null;
  message: unknown;
  route?: string | null;
  method?: string | null;
  status?: number | null;
}): void {
  const message = sanitizeErrorText(input.message);
  const code = sanitizeErrorText(input.code || '', 120) || null;
  if (isExcludedDuplicateOrMismatch(`${code || ''} ${message}`)) return;

  const event: ApplicationErrorEvent = {
    id: createEventId(),
    occurred_at: new Date().toISOString(),
    source: input.source,
    severity: input.severity || 'ERROR',
    error_code: code,
    message,
    route: input.route ? sanitizeErrorText(input.route, 300) : null,
    http_method: input.method ? sanitizeErrorText(input.method, 12).toUpperCase() : null,
    http_status: input.status ?? null,
  };
  writeErrorQueue([...readErrorQueue(), event]);
  void flushApplicationErrorQueue();
}

async function parseResponseError(response: Response): Promise<{ code: string | null; message: string }> {
  try {
    const body = await response.clone().text();
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      return {
        code: typeof record.code === 'string' ? record.code : null,
        message: String(record.message || record.error || record.details || response.statusText || `HTTP ${response.status}`),
      };
    }
    return { code: null, message: body || response.statusText || `HTTP ${response.status}` };
  } catch {
    return { code: null, message: response.statusText || `HTTP ${response.status}` };
  }
}

const trackedFetch: typeof fetch = async (input, init) => {
  if (!nativeFetch) throw new Error('Fetch is unavailable in this browser.');
  const url = getRequestUrl(input);
  try {
    const response = await nativeFetch(input, init);
    if (url && isTrackedRequest(url) && response.status >= 400) {
      const error = await parseResponseError(response);
      captureApplicationError({
        source: url.pathname.startsWith('/api/') ? 'API' : 'DATABASE',
        severity: response.status >= 500 ? 'ERROR' : 'WARNING',
        code: error.code || `HTTP_${response.status}`,
        message: error.message,
        route: url.pathname,
        method: init?.method || (input instanceof Request ? input.method : 'GET'),
        status: response.status,
      });
    }
    return response;
  } catch (error) {
    if (url && isTrackedRequest(url)) {
      captureApplicationError({
        source: url.pathname.startsWith('/api/') ? 'API' : 'DATABASE',
        severity: 'ERROR',
        code: 'NETWORK_REQUEST_FAILED',
        message: error instanceof Error ? error.message : error,
        route: url.pathname,
        method: init?.method || (input instanceof Request ? input.method : 'GET'),
      });
    }
    throw error;
  }
};

if (typeof window !== 'undefined' && nativeFetch) globalThis.fetch = trackedFetch;

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      global: { fetch: trackedFetch },
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
        storage: typeof window !== 'undefined' ? window.localStorage : undefined,
      },
    })
  : null;

export function installApplicationErrorCapture(): void {
  if (typeof window === 'undefined' || errorHandlersInstalled) return;
  errorHandlersInstalled = true;
  window.addEventListener('error', event => {
    captureApplicationError({
      source: 'BROWSER',
      code: event.error instanceof Error ? event.error.name : 'WINDOW_ERROR',
      message: event.error instanceof Error ? event.error.message : event.message,
      route: window.location.pathname,
    });
  });
  window.addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    captureApplicationError({
      source: 'BROWSER',
      code: reason instanceof Error ? reason.name : 'UNHANDLED_REJECTION',
      message: reason instanceof Error ? reason.message : reason,
      route: window.location.pathname,
    });
  });
  window.addEventListener('online', () => void flushApplicationErrorQueue());
  supabase?.auth.onAuthStateChange((_event, session) => {
    if (session) void flushApplicationErrorQueue();
  });
  void flushApplicationErrorQueue();
}

let accessToken: string | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null) {
  accessToken = token;
}

export async function resolveLoginEmail(identifier: string): Promise<string> {
  const trimmed = identifier.trim();
  if (trimmed.includes('@')) return trimmed;
  if (!supabase) return trimmed;
  const { data, error } = await supabase.rpc('email_for_username', { p_username: trimmed });
  if (error || !data) return trimmed;
  return String(data);
}

export type { Session, User };

export default supabase;
