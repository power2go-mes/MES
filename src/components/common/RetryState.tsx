import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export const RetryState: React.FC<{
  title: string;
  message: string;
  onRetry: () => void | Promise<void>;
  compact?: boolean;
}> = ({ title, message, onRetry, compact = false }) => (
  <div className={`flex items-center justify-center ${compact ? 'p-4' : 'min-h-48 p-8'}`} role="alert">
    <div className="max-w-md rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
      <AlertTriangle className="mx-auto mb-3 h-7 w-7 text-amber-700" />
      <h2 className="text-sm font-black text-slate-900">{title}</h2>
      <p className="mt-2 text-xs text-slate-600">{message}</p>
      <button type="button" onClick={() => void onRetry()} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-700">
        <RefreshCw className="h-3.5 w-3.5" /> Retry
      </button>
    </div>
  </div>
);
