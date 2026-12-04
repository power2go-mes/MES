import React, { useEffect, useState } from 'react';
import { Trash2, RefreshCw, Search, Eye, RotateCcw, AlertTriangle, CheckCircle2, X, ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../../services/api';
import { useApp } from '../../context/AppContext';

const PROTECTED_TABLES = [
  'cells', 'modules', 'batteries', 'racks', 'bms_units', 'bmu_units',
  'module_cells', 'rack_packs', 'pallets', 'production_orders',
  'supplier_imports', 'supplier_import_rows', 'cell_tests', 'module_tests',
  'controller_tests', 'battery_tests', 'quarantine_records', 'warehouse_movements',
  'release_records', 'dispatches', 'sale_history', 'rack_inspection_reports',
  'rack_shell_templates', 'rack_shell_inventory', 'rack_shell_inventory_movements',
  'product_templates', 'suppliers', 'machine_configurations', 'qr_registry',
  'genealogy_records', 'lifecycle_events', 'profiles', 'roles', 'permissions', 'role_permissions',
];

const PAGE_SIZE = 25;

export const RecycleBinView: React.FC = () => {
  const { addNotification, triggerRefresh, refreshKey } = useApp();
  const [summary, setSummary] = useState({
    total_deleted: 0,
    deleted_cells: 0,
    deleted_modules: 0,
    deleted_batteries: 0,
    deleted_racks: 0,
  });
  const [records, setRecords] = useState<any[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [tableFilter, setTableFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [detailRecord, setDetailRecord] = useState<any | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<any | null>(null);
  const [restorePreview, setRestorePreview] = useState<any | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const loadData = async (targetPage = page) => {
    setLoading(true);
    try {
      const [sumRes, recRes] = await Promise.all([
        api.getRecycleBinSummary(),
        api.getRecycleBinRecords({
          search: search.trim() || undefined,
          tableName: tableFilter || undefined,
          date: dateFilter || undefined,
          limit: PAGE_SIZE,
          offset: targetPage * PAGE_SIZE,
        }),
      ]);
      setSummary(sumRes);
      setRecords(recRes);
      setTotalCount(recRes.length > 0 ? Number(recRes[0].total_count || 0) : 0);
    } catch (err: any) {
      addNotification('error', 'Recycle Bin Error', err.message || 'Could not load deleted records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setPage(0);
    const t = window.setTimeout(() => {
      void loadData(0);
    }, search ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [search, tableFilter, dateFilter, refreshKey]);

  const handleOpenRestore = async (rec: any) => {
    setRestoreTarget(rec);
    setRestorePreview(null);
    setPreviewLoading(true);
    try {
      const preview = await api.previewRecycleBinRestore(rec.id);
      setRestorePreview(preview);
    } catch (err: any) {
      setRestorePreview({ can_restore: false, conflicts: [err.message || 'Validation failed.'] });
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      await api.restoreRecycleBinRecord(restoreTarget.id);
      addNotification('success', 'Record Restored', `${restoreTarget.display_serial} (${restoreTarget.table_name}) has been restored.`);
      setRestoreTarget(null);
      setRestorePreview(null);
      triggerRefresh();
      void loadData(page);
    } catch (err: any) {
      addNotification('error', 'Restore Failed', err.message || 'Could not restore this record.');
    } finally {
      setRestoring(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-black text-slate-900 flex items-center gap-2">
            <Trash2 className="w-5 h-5 text-emerald-600" />
            <span>Admin Recycle Bin</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Recover permanently deleted records from the database recovery layer.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData(page)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { label: 'Total Deleted', value: summary.total_deleted },
          { label: 'Deleted Cells', value: summary.deleted_cells },
          { label: 'Deleted Modules', value: summary.deleted_modules },
          { label: 'Deleted Battery Packs', value: summary.deleted_batteries },
          { label: 'Deleted Racks', value: summary.deleted_racks },
        ].map((card) => (
          <div key={card.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">{card.label}</p>
            <p className="mt-1 text-2xl font-black text-slate-900 font-mono">{card.value}</p>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by serial number or record ID..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-xs font-mono text-slate-800 focus:border-emerald-500 focus:bg-white focus:outline-none"
          />
        </div>
        <select
          value={tableFilter}
          onChange={(e) => setTableFilter(e.target.value)}
          className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 focus:border-emerald-500 focus:bg-white focus:outline-none"
        >
          <option value="">All Record Types</option>
          {PROTECTED_TABLES.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <input
          type="date"
          value={dateFilter}
          onChange={(e) => setDateFilter(e.target.value)}
          className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 focus:border-emerald-500 focus:bg-white focus:outline-none"
        />
      </div>

      {/* Table */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Record ID / Serial</th>
                <th className="px-5 py-3">Record Type</th>
                <th className="px-5 py-3">Deleted Date &amp; Time</th>
                <th className="px-5 py-3">Deleted By</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={5} className="px-5 py-10 text-center text-slate-400">Loading deleted records...</td></tr>
              ) : records.length === 0 ? (
                <tr><td colSpan={5} className="px-5 py-10 text-center text-slate-400">No deleted records found.</td></tr>
              ) : (
                records.map((rec) => (
                  <tr key={rec.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5 font-mono font-bold text-slate-900">{rec.display_serial}</td>
                    <td className="px-5 py-3.5">
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-bold text-slate-700">
                        {rec.table_name}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-slate-600">{new Date(rec.deleted_at).toLocaleString()}</td>
                    <td className="px-5 py-3.5 text-slate-600">{rec.deleted_by_name}</td>
                    <td className="px-5 py-3.5 text-right space-x-2">
                      <button
                        type="button"
                        onClick={() => setDetailRecord(rec)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>View Details</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleOpenRestore(rec)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Recover</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
          <span>Page {page + 1} of {totalPages} ({totalCount} total)</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page === 0 || loading}
              onClick={() => { const p = page - 1; setPage(p); void loadData(p); }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-bold text-slate-700 disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Prev
            </button>
            <button
              type="button"
              disabled={page + 1 >= totalPages || loading}
              onClick={() => { const p = page + 1; setPage(p); void loadData(p); }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-bold text-slate-700 disabled:opacity-40"
            >
              Next <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* View Details Modal */}
      {detailRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h3 className="text-sm font-black text-slate-900">Deleted Record Details</h3>
                <p className="text-xs font-mono text-slate-500">{detailRecord.table_name} · TX #{detailRecord.transaction_id}</p>
              </div>
              <button type="button" onClick={() => setDetailRecord(null)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3 max-h-[70vh] overflow-y-auto text-xs">
              <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                <div><span className="font-bold text-slate-500 block">Record Identity</span><span className="font-mono text-slate-900">{JSON.stringify(detailRecord.record_identity)}</span></div>
                <div><span className="font-bold text-slate-500 block">Deleted By</span><span className="text-slate-900">{detailRecord.deleted_by_name}</span></div>
                <div><span className="font-bold text-slate-500 block">Deleted At</span><span className="text-slate-900">{new Date(detailRecord.deleted_at).toLocaleString()}</span></div>
                <div><span className="font-bold text-slate-500 block">Transaction ID</span><span className="font-mono text-slate-900">{detailRecord.transaction_id}</span></div>
              </div>
              <div>
                <span className="font-bold text-slate-700 block mb-1">Original Record Data (`old_data`)</span>
                <pre className="rounded-xl bg-slate-900 text-emerald-300 p-3 text-[11px] font-mono overflow-x-auto">
                  {JSON.stringify(detailRecord.old_data, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Restore Confirmation Modal */}
      {restoreTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <h3 className="text-sm font-black text-slate-900">Confirm Record Recovery</h3>
              <button type="button" onClick={() => setRestoreTarget(null)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              <p className="text-slate-700">
                Target: <span className="font-mono font-bold text-slate-900">{restoreTarget.display_serial}</span> ({restoreTarget.table_name})
              </p>
              {previewLoading ? (
                <p className="text-slate-400">Validating conflicts &amp; dependencies...</p>
              ) : restorePreview?.can_restore ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-800 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Validation Passed</p>
                    <p className="mt-0.5">No primary key or serial conflicts detected. Ready to restore.</p>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-red-800 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">Recovery Blocked</p>
                    <ul className="list-disc pl-4 mt-1 space-y-0.5">
                      {(restorePreview?.conflicts || []).map((c: string, i: number) => <li key={i}>{c}</li>)}
                    </ul>
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRestoreTarget(null)}
                  className="rounded-xl border border-slate-200 px-4 py-2 font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!restorePreview?.can_restore || restoring || previewLoading}
                  onClick={() => void handleConfirmRestore()}
                  className="rounded-xl bg-emerald-600 px-4 py-2 font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
                >
                  {restoring ? 'Restoring...' : 'Confirm & Restore'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
