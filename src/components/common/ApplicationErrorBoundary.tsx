import { Component, type ErrorInfo, type ReactNode } from 'react';
import { captureApplicationError } from '../../lib/supabaseBrowser';

type Props = { children: ReactNode };
type State = { hasError: boolean };

export class ApplicationErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, _info: ErrorInfo): void {
    captureApplicationError({
      source: 'BROWSER',
      code: error.name,
      message: error.message,
      route: typeof window === 'undefined' ? null : window.location.pathname,
    });
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
          <section className="max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <h1 className="text-lg font-black text-slate-900">Something went wrong</h1>
            <p className="mt-2 text-sm text-slate-600">Reload the page to continue. The error will be saved when your session and database are available.</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white"
            >
              Reload
            </button>
          </section>
        </main>
      );
    }

    return this.props.children;
  }
}
