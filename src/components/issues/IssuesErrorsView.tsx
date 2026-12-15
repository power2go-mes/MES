import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Bug, Database, RefreshCw, ShieldAlert } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { RetryState } from '../common/RetryState';
import { getApplicationIssuesPage, type ApplicationIssue, type IssueCategory, type IssueSeverity } from '../../services/applicationIssues';

const PAGE_SIZE = 100;

const severityStyles: Record<IssueSeverity, string> = {
  ERROR: 'border-red-200 bg-red-50 text-red-700',
  WARNING: 'border-amber-200 bg-amber-50 text-amber-700',
};

export const IssuesErrorsView: React.FC = () => {
  const { setActiveView, setQuickSearchQuery } = useApp();
  const [issues, setIssues] = useState<ApplicationIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | IssueCategory>('ALL');
  const [severityFilter, setSeverityFilter] = useState<'ALL' | IssueSeverity>('ALL');

  const loadFirstPage = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setOffset(0);
    try {
      const result = await getApplicationIssuesPage(0, PAGE_SIZE);
      setIssues(result.issues);
      setHasMore(result.hasMore);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load issue records.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFirstPage();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadFirstPage();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [loadFirstPage]);

  const loadMore = async () => {
    const nextOffset = offset + PAGE_SIZE;
    setLoadingMore(true);
    setLoadError(null);
    try {
      const result = await getApplicationIssuesPage(nextOffset, PAGE_SIZE);
      setIssues(current => {
        const existingIds = new Set(current.map(issue => issue.id));
        return [...current, ...result.issues.filter(issue => !existingIds.has(issue.id))]
          .sort((left, right) => new Date(right.occurredAt).getTime() - new Date(left.occurredAt).getTime());
      });
      setOffset(nextOffset);
      setHasMore(result.hasMore);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load more issue records.');
    } finally {
      setLoadingMore(false);
    }
  };

  const filteredIssues = useMemo(() => issues.filter(issue => {
    if (categoryFilter !== 'ALL' && issue.category !== categoryFilter) return false;
    if (severityFilter !== 'ALL' && issue.severity !== severityFilter) return false;
    const query = search.trim().toLowerCase();
    return !query || [issue.title, issue.message, issue.reference, issue.source, issue.status]
      .some(value => value.toLowerCase().includes(query));
  }), [categoryFilter, issues, search, severityFilter]);

  const operationalCount = issues.filter(issue => issue.category === 'PRODUCTION').length;
  const applicationCount = issues.filter(issue => issue.category === 'APPLICATION').length;
  const errorCount = issues.filter(issue => issue.severity === 'ERROR').length;

  if (loadError && issues.length === 0) {
    return <RetryState title="Issues unavailable" message={loadError} onRetry={loadFirstPage} />;
  }

  return (
    <div className="mx-auto w-full max-w-7xl flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
      <header className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-amber-700">
            <AlertTriangle className="h-5 w-5" />
          </span>
          <div>
            <p className="text-[10px] font-black uppercase tracking-[0.18em] text-emerald-700">Import &amp; Trace</p>
            <h1 className="mt-1 text-xl font-black text-slate-900">Issues &amp; Errors</h1>
            <p className="mt-1 text-xs text-slate-500">Production and application problems, including errors that did not stop production.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadFirstPage()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </header>

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          { label: 'Production issues', value: operationalCount, icon: <ShieldAlert className="h-4 w-4" /> },
          { label: 'Application errors', value: applicationCount, icon: <Bug className="h-4 w-4" /> },
          { label: 'Errors', value: errorCount, icon: <Database className="h-4 w-4" /> },
        ].map(card => (
          <div key={card.label} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4">
            <span className="flex items-center gap-2 text-xs font-bold text-slate-600">{card.icon}{card.label}</span>
            <strong className="font-mono text-lg font-black text-slate-900">{card.value}</strong>
          </div>
        ))}
      </section>

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-2">
            {([
              ['ALL', 'All'],
              ['PRODUCTION', 'Production'],
              ['APPLICATION', 'Application'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setCategoryFilter(value)}
                className={`rounded-lg px-3 py-2 text-xs font-bold ${categoryFilter === value ? 'bg-slate-900 text-white' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
              >
                {label}
              </button>
            ))}
            <select
              value={severityFilter}
              onChange={event => setSeverityFilter(event.target.value as 'ALL' | IssueSeverity)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
              aria-label="Filter by severity"
            >
              <option value="ALL">All severities</option>
              <option value="ERROR">Errors</option>
              <option value="WARNING">Warnings</option>
            </select>
          </div>
          <input
            type="search"
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Search issues..."
            aria-label="Search issues"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 lg:max-w-xs"
          />
        </div>

        {loadError && <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">{loadError}</p>}

        {loading && issues.length === 0 ? (
          <div className="p-10 text-center text-xs font-semibold text-slate-500">Loading issue records...</div>
        ) : filteredIssues.length === 0 ? (
          <div className="p-10 text-center">
            <ShieldAlert className="mx-auto h-7 w-7 text-slate-300" />
            <p className="mt-2 text-sm font-bold text-slate-700">No issues found</p>
            <p className="mt-1 text-xs text-slate-500">No matching production or application issues are currently recorded.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-black uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Severity</th>
                  <th className="px-4 py-3">Issue</th>
                  <th className="px-4 py-3">Source / Reference</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Occurred</th>
                  <th className="px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredIssues.map(issue => (
                  <tr key={issue.id} className="align-top hover:bg-slate-50/60">
                    <td className="px-4 py-3">
                      <span className={`rounded-md border px-2 py-1 text-[10px] font-black ${severityStyles[issue.severity]}`}>
                        {issue.severity}
                      </span>
                    </td>
                    <td className="max-w-lg px-4 py-3">
                      <p className="font-bold text-slate-900">{issue.title}</p>
                      <p className="mt-1 break-words text-slate-600">{issue.message}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-700">{issue.source}</p>
                      <p className="mt-1 break-all font-mono text-[10px] text-slate-500">{issue.reference}</p>
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-600">{issue.status}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-500">
                      {Number.isNaN(Date.parse(issue.occurredAt)) ? '—' : new Date(issue.occurredAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3">
                      {issue.actionView && (
                        <button
                          type="button"
                          onClick={() => {
                            if (issue.actionView === 'traceability') {
                              setQuickSearchQuery(issue.reference.replace(/^(CELL|MODULE|BATTERY|BMS|BMU|RACK)\s+/, ''));
                            }
                            const actionView = issue.actionView;
                            if (actionView) setActiveView(actionView);
                          }}
                          className="whitespace-nowrap font-bold text-emerald-700 hover:text-emerald-900"
                        >
                          Open
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {hasMore && (
          <div className="border-t border-slate-100 p-4 text-center">
            <button
              type="button"
              onClick={() => void loadMore()}
              disabled={loadingMore}
              className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {loadingMore ? 'Loading...' : 'Load more'}
            </button>
          </div>
        )}
      </section>
    </div>
  );
};
