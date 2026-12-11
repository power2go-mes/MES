import React, { useEffect, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import { useApp } from '../../context/AppContext';
import { api } from '../../services/api';
import {
  Activity, AlertTriangle, ArrowUpRight, Boxes, ChevronRight, PackageCheck,
  Cpu, Factory, Layers, Pencil, RefreshCw, ShieldCheck, Trash2,
  Zap,
} from 'lucide-react';

const pipeline = [
  ['01', 'Receiving', 'supplier'], ['02', 'Cell testing', 'production'],
  ['03', 'Cell matching', 'production'], ['04', 'Module build', 'production'],
  ['05', 'Pack assembly', 'production'], ['06', 'Final release', 'production'],
] as const;

export const DashboardView: React.FC = () => {
  const { setActiveView, setActiveBatteryId, refreshKey } = useApp();
  const [stats, setStats] = useState<any | null>(null);
  const [fastSummary, setFastSummary] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [range, setRange] = useState<'7D' | '30D'>('7D');
  const [trendKind, setTrendKind] = useState<'battery' | 'module'>('battery');
  const [batteryDailyTarget, setBatteryDailyTarget] = useState(() => Number(window.localStorage.getItem('p2g_battery_daily_target_v2') || 10));
  const [productionPeriod, setProductionPeriod] = useState<'day' | 'month' | 'year' | 'custom'>('month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [filterDate, setFilterDate] = useState(() => new Date());
  const [hoveredTrend, setHoveredTrend] = useState<{ label: string; value: number } | null>(null);
  const [moduleDailyTarget, setModuleDailyTarget] = useState(() => Number(window.localStorage.getItem('p2g_module_daily_target_v2') || 20));
  const [hiddenProductionSeries, setHiddenProductionSeries] = useState<string[]>([]);
  const [hoveredProduction, setHoveredProduction] = useState<{ row: any; date: string } | null>(null);
  const [tooltipPosition, setTooltipPosition] = useState({ x: 0, y: 0 });
  const [chartZoom, setChartZoom] = useState(1);
  const zoomFrame = useRef<number | null>(null);
  const [selectedProductionMonth, setSelectedProductionMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [productionMode, setProductionMode] = useState<'month' | 'day'>('month');
  const [selectedProductionDay, setSelectedProductionDay] = useState(() => new Date().toISOString().slice(0, 10));
  const productionChartRef = useRef<HTMLDivElement>(null);
  const requestVersion = useRef(0);

  const loadStats = async () => {
    const requestId = ++requestVersion.current;
    setLoading(true);
    setLoadError(null);
    try {
      const result = await api.getDashboardStats(undefined, undefined, (summary, source) => {
        if (requestId !== requestVersion.current) return;
        if (source === 'cache') { setStats(summary); setFastSummary(null); setLoading(false); }
        else setFastSummary(summary);
      });
      if (requestId === requestVersion.current) { setStats(result); setFastSummary(null); setLoadError(null); }
    } catch (error: any) {
      if (requestId === requestVersion.current) setLoadError(error?.message || 'Unable to load dashboard telemetry.');
    } finally {
      if (requestId === requestVersion.current) setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const requestId = ++requestVersion.current;
    const refresh = async () => {
      try {
        const result = await api.getDashboardStats(undefined, undefined, (summary, source) => {
          if (cancelled || requestId !== requestVersion.current) return;
          if (source === 'cache') { setStats(summary); setFastSummary(null); setLoading(false); }
          else setFastSummary(summary);
        });
        if (!cancelled && requestId === requestVersion.current) { setStats(result); setFastSummary(null); setLoadError(null); }
      } catch (error: any) {
        if (!cancelled && requestId === requestVersion.current) setLoadError(error?.message || 'Unable to load dashboard telemetry.');
      } finally { if (!cancelled && requestId === requestVersion.current) setLoading(false); }
    };
    setLoading(true);
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 60000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [refreshKey]);

  if (loadError && !stats) return <div className="flex-1 grid place-items-center p-8"><div className="max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
    <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-slate-700" /><h2 className="text-base font-black text-slate-900">Dashboard unavailable</h2>
    <p className="mt-2 text-xs text-slate-500">{loadError}</p><button type="button" onClick={() => void loadStats()} className="mt-5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white">Retry</button>
  </div></div>;

  if (!stats && fastSummary) {
    const summaryCellBuckets = Array.isArray(fastSummary.cellBuckets) ? fastSummary.cellBuckets : [];
    const summaryCellValue = summaryCellBuckets.find((row: any) => String(row.label || '').toLowerCase() === 'floor stock')?.value;
    const summaryRackValue = Array.isArray(fastSummary.rackStatusBuckets)
      ? fastSummary.rackStatusBuckets.reduce((total: number, row: any) => total + Number(row.value || 0), 0)
      : undefined;
    const summaryCards = [
      ['Cells tracked', fastSummary.inventory?.totalCells],
      ['Floor stock', summaryCellValue],
      ['Battery packs', fastSummary.batteryPackTotal],
      ['Racks / cabinets', summaryRackValue],
      ['Capacity produced', fastSummary.production?.capacityProducedKwh],
    ];
    return <div className="flex-1 p-6 md:p-8"><div className="mx-auto max-w-5xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex items-center gap-3"><RefreshCw className="h-4 w-4 animate-spin text-emerald-600" /><div><h2 className="text-sm font-black text-slate-900">Dashboard summary</h2><p className="mt-1 text-xs text-slate-500">Loading detailed production and warehouse breakdowns…</p></div></div>
      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3">{summaryCards.map(([label, value]) => <div key={label} className="rounded-xl border border-slate-100 bg-slate-50 p-3"><p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-1 text-lg font-black text-slate-900">{value == null ? '—' : Number(value).toLocaleString()}{label === 'Capacity produced' && value != null ? ' kWh' : ''}</p></div>)}</div>
    </div></div>;
  }

  if (!stats) return <div className="flex-1 grid place-items-center p-8"><div className="text-center"><p className="mt-3 text-[11px] font-black uppercase tracking-[0.18em] text-slate-500">Loading line telemetry</p></div></div>;

  const inventory = stats.inventory || {};
  const quality = stats.quality || {};
  const controller = stats.controllerInventory || {};
  const totalCells = Math.max(1, Number(inventory.totalCells || 0));
  const yieldRate = Number(quality.firstPassYieldPercent || 0);
  const liveCellBuckets = Array.isArray(stats.cellBuckets) ? stats.cellBuckets : [];
  const cellBucketValues = new Map<string, number>(liveCellBuckets.map((row: any) => [String(row.label), Number(row.value) || 0] as [string, number]));
  const issuedCells = cellBucketValues.get('Issued') ?? 0;
  const statusRows = [
    { label: 'In Stock', value: cellBucketValues.get('In Stock') ?? Number(inventory.inStockCells || 0), color: '#36a852' },
    { label: 'Floor Stock', value: cellBucketValues.get('Floor Stock') ?? Number(inventory.floorStockCells || 0), color: '#2a9bd2' },
    { label: 'In Module', value: cellBucketValues.get('In Module') ?? Number(inventory.inModuleCells || 0), color: '#1b1b1b' },
    { label: 'In Pack', value: cellBucketValues.get('In Pack') ?? Number(inventory.inPackCells || 0), color: '#e8a323' },
    { label: 'In Rack', value: cellBucketValues.get('In Rack') ?? Number(inventory.inRackCells || 0), color: '#0ea5e9' },
    { label: 'Karachi Warehouse', value: cellBucketValues.get('Karachi Warehouse') ?? Number(inventory.karachiWarehouseCells || 0), color: '#14532d' },
    { label: 'Lahore Warehouse', value: cellBucketValues.get('Lahore Warehouse') ?? Number(inventory.lahoreWarehouseCells || 0), color: '#2563eb' },
    { label: 'Sold', value: cellBucketValues.get('Sold') ?? Number(inventory.soldCells || 0), color: '#059669' },
    { label: 'Damage', value: cellBucketValues.get('Damage') ?? cellBucketValues.get('Scrap') ?? Number(inventory.scrapCells || 0), color: '#b7b7b7' },
    { label: 'Reusable', value: cellBucketValues.get('Reusable') ?? cellBucketValues.get('Recycle') ?? 0, color: '#538D22' },
    { label: 'Issued', value: issuedCells, color: '#3aaa35' },
  ];
  const available = statusRows
    .filter(row => row.label === 'In Stock' || row.label === 'Floor Stock')
    .reduce((sum, row) => sum + row.value, 0);
  const statusTotal = Math.max(1, statusRows.reduce((sum, row) => sum + row.value, 0));
  let donutOffset = 0;
  const donut = statusRows.map(row => { const start = donutOffset; donutOffset += row.value / statusTotal * 100; return `${row.color} ${start}% ${donutOffset}%`; }).join(', ');
  const recentBatteries = (stats.recentBatteries || []).slice(0, 5);
  const packColors = ['#2563eb', '#f59e0b', '#16a34a'];
  const packRows = (stats.batteryPackBuckets || []).map((row: any, index: number) => ({
    label: String(row.label || 'Unnamed Pack'),
    value: Math.max(0, Number(row.value) || 0),
    color: packColors[index % packColors.length],
  }));
  const rackCapacities = [25, 45, 60, 70, 75];
  const rackCountByCapacity = new Map<number, number>();
  (stats.rackStatusBuckets || []).forEach((row: any) => {
    (row.rackTypes || []).forEach((rackType: any) => {
      const match = String(rackType.rackType || '').match(/^(?:RACK|CABINET)_(\d+(?:\.\d+)?)KWH$/i);
      const capacity = match ? Number(match[1]) : 0;
      if (capacity > 0) {
        rackCountByCapacity.set(capacity, (rackCountByCapacity.get(capacity) || 0) + Math.max(0, Number(rackType.value) || 0));
      }
    });
  });
  const allCapacities = Array.from(new Set([...rackCapacities, ...Array.from(rackCountByCapacity.keys())])).sort((a, b) => a - b);
  const rackCapacityRows = allCapacities
    .filter(cap => rackCapacities.includes(cap) || (rackCountByCapacity.get(cap) || 0) > 0)
    .map(capacity => ({
      label: `${capacity === 70 ? '67.5' : capacity} kWh ${capacity <= 25 ? 'rack' : 'cabinet'}`,
      value: rackCountByCapacity.get(capacity) || 0,
    }));
  const rackCountTotal = rackCapacityRows.reduce((sum, row) => sum + row.value, 0);
  const moduleProgressRows = (stats.moduleProgressBuckets || []).map((row: any) => ({
    label: String(row.label || 'Unknown'),
    value: Math.max(0, Number(row.value) || 0),
  }));
  const moduleProgressTotal = Math.max(1, moduleProgressRows.reduce((sum: number, row: any) => sum + row.value, 0));
  const rackProgressRows = (stats.rackStatusBuckets || []).map((row: any) => ({
    label: String(row.label || 'Unknown').replace(/_/g, ' '),
    value: Math.max(0, Number(row.value) || 0),
  }));
  const rackProgressTotal = Math.max(1, rackProgressRows.reduce((sum: number, row: any) => sum + row.value, 0));
  const packMax = Math.max(1, ...packRows.map((row: any) => row.value));
  const packTrend = Array.isArray(stats.batteryPackTrend) ? stats.batteryPackTrend : [];
  const moduleTrend = Array.isArray(stats.moduleTypeTrend) ? stats.moduleTypeTrend : [];
  const trendLabels = Array.from(new Set([...packTrend, ...moduleTrend].map((point: any) => String(point.label)))).sort();
  const filteredTrendLabels = trendLabels.filter(label => {
    const date = new Date(`${label}T00:00:00`); const now = filterDate;
    if (productionPeriod === 'day') return date.toDateString() === now.toDateString();
    if (productionPeriod === 'month') return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
    if (productionPeriod === 'year') return date.getFullYear() === now.getFullYear();
    if (!customStart) return true;
    return date >= new Date(`${customStart}T00:00:00`) && (!customEnd || date <= new Date(`${customEnd}T23:59:59`));
  });
  const moduleTrendNames = Array.from(new Set(moduleTrend.flatMap((point: any) => (point.series || []).map((row: any) => String(row.name)))));
  const trendSeries = [
    ...packRows.map((row: any, index: number) => ({ key: `battery:${row.label}`, name: `Battery · ${row.label}`, sourceName: row.label, kind: 'battery', color: ['#16a34a', '#f59e0b', '#0f172a'][index % 3] })),
    ...moduleTrendNames.map((name: string, index: number) => ({ key: `module:${name}`, name: `Module · ${name}`, sourceName: name, kind: 'module', color: ['#10b981', '#64748b', '#059669'][index % 3] })),
  ];
  const trendValue = (series: any, label: string) => {
    const source = series.kind === 'module' ? moduleTrend : packTrend;
    const point = source.find((item: any) => String(item.label) === label);
    return Number(point?.series?.find((item: any) => String(item.name) === series.sourceName)?.value) || 0;
  };
  const visibleTrendSeries = trendSeries.filter((series: any) => series.kind === trendKind);
  const trendMax = Math.max(1, ...visibleTrendSeries.flatMap((series: any) => trendLabels.map(label => trendValue(series, label))));
  const selectedTrendValues = filteredTrendLabels.map(label => visibleTrendSeries.reduce((sum: number, series: any) => sum + trendValue(series, label), 0));
  const selectedTrendTarget = trendKind === 'module' ? moduleDailyTarget : batteryDailyTarget;
  const selectedTrendScale = Math.ceil(Math.max(1, selectedTrendTarget, ...selectedTrendValues) * 1.2 / 3) * 3;
  const chartWidth = 760;
  const chartHeight = 190;
  const chartPoint = (index: number, value: number) => ({
    x: trendLabels.length > 1 ? (index / (trendLabels.length - 1)) * chartWidth : chartWidth / 2,
    y: chartHeight - ((value / trendMax) * (chartHeight - 24)) - 12,
  });

  const productionChart = (() => {
    const points = Array.isArray(stats.batteryPackTrend) ? stats.batteryPackTrend : [];
    const now = new Date();
    const start = productionPeriod === 'day'
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)
      : productionPeriod === 'month'
        ? new Date(now.getFullYear(), now.getMonth() - 11, 1)
        : customStart ? new Date(`${customStart}T00:00:00`) : new Date(now.getFullYear(), now.getMonth(), 1);
    const end = productionPeriod === 'custom' && customEnd ? new Date(`${customEnd}T23:59:59`) : now;
    const buckets = new Map<string, { label: string; lv: number; hv: number }>();
    points.forEach((point: any) => {
      const date = new Date(`${String(point.label)}T00:00:00`);
      if (Number.isNaN(date.getTime()) || date < start || date > end) return;
      const key = productionPeriod === 'month' ? `${date.getFullYear()}-${date.getMonth()}` : String(point.label);
      const label = productionPeriod === 'month' ? date.toLocaleDateString('en-US', { month: 'short' }) : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const bucket = buckets.get(key) || { label, lv: 0, hv: 0 };
      (point.series || []).forEach((series: any) => {
        const name = String(series.name || '').toUpperCase();
        const isHv = /HV|7\.5|67\.5|60|70|75/.test(name);
        const capacity = Number(String(series.name || '').match(/(\d+(?:\.\d+)?)\s*KWH/i)?.[1] || (isHv ? 7.5 : 5));
        if (isHv) bucket.hv += Number(series.value || 0) * capacity;
        else bucket.lv += Number(series.value || 0) * capacity;
      });
      buckets.set(key, bucket);
    });
    return Array.from(buckets.values()).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  })();
  const productionMax = Math.max(1, ...productionChart.map(row => row.lv + row.hv));
  const moduleChart = (() => {
    const points = Array.isArray(stats.moduleTypeTrend) ? stats.moduleTypeTrend : [];
    return points.filter((point: any) => {
      const date = new Date(`${String(point.label)}T00:00:00`);
      const now = new Date();
      const start = productionPeriod === 'day' ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6) : productionPeriod === 'month' ? new Date(now.getFullYear(), now.getMonth() - 11, 1) : customStart ? new Date(`${customStart}T00:00:00`) : new Date(now.getFullYear(), now.getMonth(), 1);
      const end = productionPeriod === 'custom' && customEnd ? new Date(`${customEnd}T23:59:59`) : now;
      return date >= start && date <= end;
    }).map((point: any) => ({ label: new Date(`${point.label}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), value: (point.series || []).reduce((sum: number, row: any) => sum + Number(row.value || 0), 0) }));
  })();
  const moduleChartMax = Math.max(moduleDailyTarget, 1, ...moduleChart.map(row => row.value));
  const dailyProductionTrend = Array.isArray(stats.dailyProductionTrend) ? stats.dailyProductionTrend : [];
  const groupedProduction = dailyProductionTrend.filter((point: any) => {
    const date = new Date(`${String(point.label)}T00:00:00`);
    const now = new Date();
    const [selectedYear, selectedMonth] = selectedProductionMonth.split('-').map(Number);
    const start = productionPeriod === 'day' ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6) : productionPeriod === 'month' ? new Date(selectedYear, selectedMonth - 1, 1) : productionPeriod === 'year' ? new Date(now.getFullYear(), 0, 1) : customStart ? new Date(`${customStart}T00:00:00`) : new Date(selectedYear, selectedMonth - 1, 1);
    const end = productionPeriod === 'custom' && customEnd ? new Date(`${customEnd}T23:59:59`) : productionPeriod === 'month' ? new Date(selectedYear, selectedMonth, 0, 23, 59, 59) : now;
    return date >= start && date <= end;
  });
  const hourlyProduction = (Array.isArray(stats.productionHourlyTrend) ? stats.productionHourlyTrend : []).filter((point: any) => String(point.label) === selectedProductionDay).map((point: any) => ({ ...point, label: `${String(point.hour).padStart(2, '0')}:00` }));
  const monthStart = new Date(`${selectedProductionMonth}-01T00:00:00`); const monthDays = Number.isNaN(monthStart.getTime()) ? 0 : new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
  const chartMonth = Array.from({ length: monthDays }, (_, index) => { const day = `${selectedProductionMonth}-${String(index + 1).padStart(2, '0')}`; const source = dailyProductionTrend.find((point: any) => String(point.label) === day) || {}; return { label: day, moduleAssembly: Number(source.moduleAssembly) || 0, laserWelding: Number(source.laserWelding) || 0, packAssembled: Number(source.packAssembled) || 0, kwh: Number(source.kwh) || 0 }; });
  const chartProduction = productionMode === 'day' ? hourlyProduction : chartMonth;
  const productionSeries = [
    ['moduleAssembly', '#1687D9', 'Module assembly'],
    ['laserWelding', '#63D3EA', 'Laser welding'],
    ['packAssembled', '#F9DF0A', 'Pack assembled'],
    ['kwh', '#7046C8', 'kWh'],
  ] as const;
  const groupedMax = Math.max(1, ...chartProduction.map((row: any) => Math.max(...productionSeries.filter(([key]) => !hiddenProductionSeries.includes(key)).map(([key]) => Number(row[key]) || 0))));
  const handleChartWheel = (event: React.WheelEvent) => {
    event.preventDefault(); event.stopPropagation();
    if (zoomFrame.current !== null) return;
    const direction = event.deltaY < 0 ? 0.1 : -0.1;
    zoomFrame.current = window.requestAnimationFrame(() => { setChartZoom(current => Math.min(2.5, Math.max(1, Number((current + direction).toFixed(2))))); zoomFrame.current = null; });
  };
  const exportProductionPdf = async () => {
    if (!productionChartRef.current) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 2800; canvas.height = 1440;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas is unavailable');
      context.scale(2, 2);
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#0f172a'; context.font = '700 28px Arial'; context.fillText(`Production · ${selectedProductionMonth}`, 48, 48);
      const left = 72; const top = 90; const chartWidth = 1260; const chartHeight = 500;
      context.strokeStyle = '#e2e8f0'; context.lineWidth = 1; context.fillStyle = '#64748b'; context.font = '12px Arial';
      for (let line = 0; line <= 4; line += 1) { const y = top + chartHeight - (line / 4) * chartHeight; context.beginPath(); context.moveTo(left, y); context.lineTo(left + chartWidth, y); context.stroke(); context.fillText(String(Math.round(groupedMax * line / 4)), 24, y + 4); }
      const activeSeries = productionSeries.filter(([key]) => !hiddenProductionSeries.includes(key));
      const slot = chartWidth / Math.max(1, groupedProduction.length); const barWidth = Math.max(3, Math.min(24, slot / Math.max(1, activeSeries.length + 2)));
      chartProduction.forEach((row: any, index: number) => { const groupWidth = activeSeries.length * barWidth; const groupStart = left + index * slot + (slot - groupWidth) / 2; activeSeries.forEach(([key, color], seriesIndex) => { const value = Number(row[key]) || 0; const height = (value / groupedMax) * chartHeight; context.fillStyle = color; context.fillRect(groupStart + seriesIndex * barWidth, top + chartHeight - height, barWidth - 2, height); }); context.fillStyle = '#64748b'; context.font = '11px Arial'; context.textAlign = 'center'; context.fillText(String(row.label).slice(5), left + index * slot + slot / 2, top + chartHeight + 22); });
      context.textAlign = 'left'; let legendX = left; const legendY = top + chartHeight + 58; context.font = '12px Arial'; activeSeries.forEach(([key, color, name]) => { context.fillStyle = color; context.fillRect(legendX, legendY - 10, 12, 12); context.fillStyle = '#475569'; context.fillText(name, legendX + 18, legendY); legendX += context.measureText(name).width + 46; });
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const margin = 10;
      const width = 297 - margin * 2;
      const height = Math.min((canvas.height * width) / canvas.width, 190);
      doc.setFontSize(16);
      doc.text(`Production · ${selectedProductionMonth}`, margin, 12);
      doc.addImage(canvas.toDataURL('image/png'), 'PNG', margin, 18, width, height);
      doc.save(`power2go-production-${selectedProductionMonth}.pdf`);
    } catch (error) {
      console.error('Production PDF export failed:', error);
      window.alert('Unable to export the production graph. Please try again.');
    }
  };

  const deleteBattery = async (battery: any) => {
    if (!window.confirm(`Delete battery ${battery.serialNumber}? Its reserved cells and controllers will return to inventory.`)) return;
    try { await api.deleteBattery(battery.id); await loadStats(); }
    catch (error: any) { setLoadError(error?.message || 'Unable to delete battery.'); }
  };

  return (
    <div className="dashboard-view flex-1 overflow-y-auto bg-slate-50 px-4 py-5 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-[1500px] space-y-5">
        {loadError && <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900"><span>Dashboard refresh failed. Existing values are still shown. {loadError}</span><button type="button" onClick={() => void loadStats()} className="shrink-0 rounded-lg border border-amber-300 px-3 py-1.5 font-bold">Retry</button></div>}
        {false && <>
        {/* Studio Control Room Header */}
        <section className="dashboard-hero relative overflow-hidden rounded-2xl border border-slate-200 bg-white px-5 py-5 shadow-sm sm:px-7 sm:py-6">
          <div className="dashboard-grid absolute inset-0 opacity-10" />
          <div className="relative flex flex-col justify-between gap-5 lg:flex-row lg:items-center">
            <div className="flex items-start gap-4 max-w-2xl">
              <div className="hidden sm:flex p-3 bg-emerald-50 rounded-2xl border border-emerald-200 text-emerald-700 shrink-0 mt-0.5">
                <Activity className="h-6 w-6" />
              </div>
              <div>
                <div className="mb-2 flex flex-wrap items-center gap-2 text-[10px] font-black uppercase tracking-[0.16em]">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 text-emerald-700">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    Line 01 Online
                  </span>
                  <span className="text-slate-400">Power2Go MES · Control Room</span>
                </div>
                <h1 className="text-2xl font-black tracking-tight text-slate-900 sm:text-3xl">
                  Good morning, Administrator.
                </h1>
                <p className="mt-1.5 max-w-xl text-xs leading-5 text-slate-500">
                  Real-time manufacturing telemetry across Floor Stock, Module Assembly, Battery Packs, and Rack Systems.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => void loadStats()}
                className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 hover:border-emerald-500 hover:bg-slate-50 transition-colors shadow-2xs"
              >
                <RefreshCw className={`h-4 w-4 text-emerald-600 ${loading ? 'animate-spin' : ''}`} />
                {loading ? 'Refreshing' : 'Refresh'}
              </button>
              <button
                type="button"
                onClick={() => { setActiveBatteryId(null); setActiveView('production-flow'); }}
                className="flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-700 transition-colors shadow-xs"
              >
                <Sparkles className="h-4 w-4" />
                Start a Batch
              </button>
            </div>
          </div>

          <div className="relative mt-6 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-4 stagger-children">
            <HeroMetric label="Line state" value="RUNNING" accent="text-emerald-700" />
            <HeroMetric label="Cells tracked" value={Number(inventory.totalCells || 0).toLocaleString()} accent="text-slate-900" />
            <HeroMetric label="Packs released" value={Number(inventory.finishedBatteries || 0).toLocaleString()} accent="text-slate-900" />
            <HeroMetric label="Open batches" value={Number(stats.orders?.inProcess || 0).toLocaleString()} accent="text-slate-900" />
          </div>
        </section></>}

        {false && <Panel
          eyebrow="Production report"
          title={`Production Report - ${new Date().getFullYear()}`}
          action={<div className="flex flex-wrap items-center gap-2">
            {(['day', 'month', 'custom'] as const).map(period => <button key={period} type="button" onClick={() => setProductionPeriod(period)} className={`rounded-lg px-3 py-1.5 text-[10px] font-black capitalize ${productionPeriod === period ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-500'}`}>{period === 'day' ? 'Day' : period === 'month' ? 'Month' : 'Custom'}</button>)}
            {productionPeriod === 'custom' && <><input type="date" value={customStart} onChange={event => setCustomStart(event.target.value)} className="rounded-lg border border-slate-200 px-2 py-1 text-[10px]" /><span className="text-[10px] text-slate-400">to</span><input type="date" value={customEnd} onChange={event => setCustomEnd(event.target.value)} className="rounded-lg border border-slate-200 px-2 py-1 text-[10px]" /></>}
          </div>}
        >
          <div className="mt-5 grid grid-cols-3 gap-3 text-center">
            {[['Total production', productionChart.reduce((sum, row) => sum + row.lv + row.hv, 0)], ['LV production', productionChart.reduce((sum, row) => sum + row.lv, 0)], ['HV production', productionChart.reduce((sum, row) => sum + row.hv, 0)]].map(([label, value]) => <div key={String(label)}><p className="text-[9px] font-black uppercase text-slate-400">{label}</p><p className="mt-1 text-lg font-black text-slate-900">{Number(value).toFixed(1)} kWh</p></div>)}
          </div>
          <div className="mt-6 h-64 border-b border-l border-slate-200 px-3 pb-5 pt-3">
            {productionChart.length === 0 ? <div className="grid h-full place-items-center text-xs text-slate-400">No production data for this period</div> : <div className="flex h-full items-end gap-2">
              {productionChart.map(row => { const total = row.lv + row.hv; const height = Math.max(3, (total / productionMax) * 100); const lvHeight = total ? (row.lv / total) * height : 0; return <div key={row.label} className="flex h-full flex-1 flex-col items-center justify-end"><div className="flex w-full max-w-12 flex-col justify-end" style={{ height: `${height}%` }}><div className="bg-amber-400" style={{ height: `${height - lvHeight}%` }} title={`HV: ${row.hv.toFixed(1)} kWh`} /><div className="bg-blue-600" style={{ height: `${lvHeight}%` }} title={`LV: ${row.lv.toFixed(1)} kWh`} /></div><span className="mt-2 text-[9px] text-slate-500">{row.label}</span></div>; })}
            </div>}
          </div>
          <div className="mt-3 flex gap-4 text-[10px] font-bold text-slate-500"><span><i className="mr-1 inline-block h-2 w-2 bg-blue-600" />LV</span><span><i className="mr-1 inline-block h-2 w-2 bg-amber-400" />HV</span></div>
          <div className="mt-8 border-t border-slate-100 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-[10px] font-black uppercase tracking-wider text-slate-400">Module production</p><p className="text-sm font-black text-slate-800">Daily module output</p></div><label className="flex items-center gap-2 text-[10px] font-bold text-slate-500">Daily target <input type="number" min="0" step="1" value={moduleDailyTarget} onChange={event => { const value = Math.max(0, Number(event.target.value) || 0); setModuleDailyTarget(value); window.localStorage.setItem('p2g_module_daily_target_v2', String(value)); }} className="w-16 rounded-lg border border-slate-200 px-2 py-1 text-right text-xs text-slate-800" /> modules</label></div>
            <div className="relative mt-4 h-44 border-b border-l border-slate-200 px-2 pb-5 pt-2"><div className="pointer-events-none absolute inset-x-2 border-t-2 border-dotted border-emerald-500" style={{ bottom: `${Math.min(100, (moduleDailyTarget / moduleChartMax) * 100)}%` }} /><div className="flex h-full items-end gap-1.5">{moduleChart.length === 0 ? <div className="grid h-full w-full place-items-center text-xs text-slate-400">No module data for this period</div> : moduleChart.map(row => <div key={row.label} className="group relative flex h-full flex-1 items-end"><div className="w-full rounded-t bg-slate-700 transition-colors group-hover:bg-emerald-600" style={{ height: `${Math.max(2, (row.value / moduleChartMax) * 100)}%` }}><span className="pointer-events-none absolute bottom-full left-1/2 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-[10px] font-bold text-white group-hover:block">{row.label}: {row.value} modules</span></div></div>)}</div></div>
            <div className="mt-2 flex items-center justify-between text-[9px] text-slate-400"><span>{moduleChart[0]?.label || ''}</span><span className="font-bold text-emerald-600">Daily target: {moduleDailyTarget}</span><span>{moduleChart[moduleChart.length - 1]?.label || ''}</span></div>
          </div>
        </Panel>}

        {/* Production Rhythm & Inventory Composition */}
        <section className="grid grid-cols-1 gap-5">
          <Panel title="Production" action={<div className="flex flex-wrap items-center justify-end gap-2"><button type="button" aria-label="Refresh production chart" onClick={() => void loadStats()} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><RefreshCw className={`h-5 w-5 ${loading ? 'animate-spin' : ''}`} /></button><div className="flex rounded-lg bg-slate-100 p-1">{(['month', 'day'] as const).map(mode => <button key={mode} type="button" onClick={() => setProductionMode(mode)} className={`rounded-md px-2.5 py-1 text-[10px] font-bold capitalize ${productionMode === mode ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-500'}`}>{mode}</button>)}</div><label className="flex items-center gap-2 text-xs font-semibold text-slate-500"><span>{productionMode === 'day' ? 'Date' : 'Month'}</span><input aria-label={productionMode === 'day' ? 'Production date' : 'Production month'} type={productionMode === 'day' ? 'date' : 'month'} value={productionMode === 'day' ? selectedProductionDay : selectedProductionMonth} onChange={event => productionMode === 'day' ? setSelectedProductionDay(event.target.value) : setSelectedProductionMonth(event.target.value)} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-semibold text-slate-700" /></label><button type="button" onClick={() => void exportProductionPdf()} className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700">Export PDF</button></div>}>
            <div ref={productionChartRef} className="mt-6 border-b border-slate-100 bg-white px-1 pb-3">
              <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 px-2">{productionSeries.map(([key, color, label]) => <button key={key} type="button" onClick={() => setHiddenProductionSeries(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key])} className={`flex items-center gap-2 text-xs font-semibold transition ${hiddenProductionSeries.includes(key) ? 'text-slate-400 line-through' : 'text-slate-600 hover:text-slate-900'}`}><i className="h-3 w-3 rounded-full" style={{ backgroundColor: hiddenProductionSeries.includes(key) ? '#cbd5e1' : color }} />{label}</button>)}</div>
              {chartProduction.length === 0 ? <div className="grid h-56 place-items-center text-xs text-slate-400">No production data for this period</div> : <div className="w-full overflow-visible">
                <div className="w-full">
                  <div className="relative h-96 overflow-hidden border-b border-l border-slate-200 pl-12 pb-8" style={{ overscrollBehavior: 'none', touchAction: 'none' }} onWheelCapture={handleChartWheel}>
                    <span className="pointer-events-none absolute left-1 top-0 text-[10px] font-semibold text-slate-400">kWh</span>
                    {[0, 1, 2, 3, 4].map((line) => <div key={line} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-100" style={{ bottom: `${8 + line * 22}%` }}><span className="absolute -left-10 -top-2 w-8 text-right text-[10px] leading-4 text-slate-400">{Math.round(groupedMax * (line / 4))}</span></div>)}
                    <div className="relative flex h-full gap-1 px-1 pt-2 sm:gap-2" style={{ width: `${chartZoom * 100}%` }} onWheel={event => { event.preventDefault(); event.stopPropagation(); setChartZoom(current => Math.min(2.5, Math.max(1, current + (event.deltaY < 0 ? 0.1 : -0.1)))); }}>{chartProduction.map((row: any) => <div key={row.label} className="group flex h-full min-w-0 flex-1 items-end justify-center gap-px sm:gap-0.5" onMouseEnter={event => { const box = event.currentTarget.parentElement?.parentElement?.getBoundingClientRect(); if (box) setTooltipPosition({ x: Math.min(event.clientX - box.left + 12, 520), y: Math.min(event.clientY - box.top + 12, 220) }); setHoveredProduction({ row, date: String(row.label) }); }} onMouseLeave={() => setHoveredProduction(null)}>{productionSeries.filter(([key]) => !hiddenProductionSeries.includes(key)).map(([key, color, name]) => { const value = Number(row[key]) || 0; return <div key={key} className="relative h-full min-w-0 flex-1 rounded-t-sm transition-opacity group-hover:opacity-90" style={{ height: `${Math.max(value ? 2 : 0, (value / groupedMax) * 100)}%`, backgroundColor: color }} title={`${name}: ${value} kWh`} />; })}<span className="absolute bottom-[-20px] text-[8px] text-slate-400 sm:text-[9px]">{productionMode === 'day' ? String(row.label) : String(row.label).slice(8)}</span></div>)}</div>
                    {hoveredProduction && <div className="pointer-events-none absolute z-30 min-w-56 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-700 shadow-xl" style={{ left: Math.min(tooltipPosition.x, 520), top: Math.min(tooltipPosition.y, 220) }}><div className="mb-2 border-b border-slate-100 pb-2 font-semibold">{productionMode === 'day' ? new Date(`${selectedProductionDay}T00:00:00`).toLocaleDateString('en-GB') : new Date(`${hoveredProduction.date}T00:00:00`).toLocaleDateString('en-GB')}</div>{productionSeries.filter(([key]) => !hiddenProductionSeries.includes(key)).map(([key, color, name]) => <div key={key} className="flex items-center justify-between gap-5 py-1"><span className="flex items-center gap-2 font-medium"><i className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />{name}</span><b>{Number(hoveredProduction.row[key]) || 0} kWh</b></div>)}</div>}
                  </div>
                </div>
              </div>}
            </div>
          </Panel>

          {false && <Panel
            eyebrow="Inventory composition"
            title="Where the cells are"
            action={<PanelIcon icon={<Boxes className="h-5 w-5" />} />}
          >
            <div className="mt-5 flex items-center gap-6">
              <div className="relative grid h-40 w-40 shrink-0 place-items-center rounded-full shadow-inner" style={{ background: `conic-gradient(${donut})` }}>
                <div className="grid h-28 w-28 place-items-center rounded-full bg-white text-center shadow-sm">
                  <strong className="text-2xl font-black text-slate-900">{totalCells.toLocaleString()}</strong>
                  <span className="text-[9px] font-bold uppercase tracking-wider text-slate-400">tracked cells</span>
                </div>
              </div>
              <div className="min-w-0 flex-1 space-y-2.5">
                {statusRows.map(row => (
                  <div key={row.label} className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex min-w-0 items-center gap-2 font-semibold text-slate-600">
                      <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: row.color }} />
                      <span className="truncate">{row.label}</span>
                    </span>
                    <b className="font-mono text-slate-900">{row.value.toLocaleString()}</b>
                  </div>
                ))}
              </div>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-2 border-t border-slate-100 pt-4">
              <div className="rounded-xl border border-emerald-100 bg-emerald-50 px-3 py-2">
                <p className="text-[9px] font-black uppercase tracking-[0.14em] text-emerald-700">Available now</p>
                <p className="mt-1 text-lg font-black text-emerald-900">{available.toLocaleString()}</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                <p className="text-[9px] font-black uppercase tracking-[0.14em] text-slate-500">Utilized / placed</p>
                <p className="mt-1 text-lg font-black text-slate-900">{Math.max(0, totalCells - available).toLocaleString()}</p>
              </div>
            </div>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-emerald-500 transition-all duration-500" style={{ width: `${Math.min(100, available / totalCells * 100)}%` }} />
            </div>
          </Panel>}
        </section>

        {/* Pack Mix, Rack Inventory, Quality, Controllers, Routing */}
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-3 stagger-children">
          <Panel eyebrow="Pack mix" title="Battery packs by model" action={<PanelIcon icon={<Factory className="h-5 w-5" />} />}>
            <div className="mt-5 space-y-4">
              {packRows.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-400">No pack model data yet</div>
              ) : (
                packRows.map((row: any) => (
                  <div key={row.label}>
                    <div className="mb-1 flex items-center justify-between gap-3 text-xs">
                      <span className="flex min-w-0 items-center gap-2 font-semibold text-slate-600">
                        <i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: row.color }} />
                        <span className="truncate">{row.label}</span>
                      </span>
                      <b className="font-mono text-slate-900">{row.value.toLocaleString()}</b>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                      <div className="h-full rounded-full transition-all duration-500" style={{ width: `${(row.value / packMax) * 100}%`, background: row.color }} />
                    </div>
                  </div>
                ))
              )}
            </div>
          </Panel>

          <Panel eyebrow="Rack inventory" title={`Racks by capacity · ${rackCountTotal.toLocaleString()} total`} action={<PanelIcon icon={<PackageCheck className="h-5 w-5" />} />}>
            <div className="mt-5 space-y-2.5">
              {rackCapacityRows.map(row => (
                <div key={row.label} className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                  <span className="font-semibold text-slate-700">{row.label}</span>
                  <b className="font-mono font-black text-slate-900">{row.value.toLocaleString()}</b>
                </div>
              ))}
            </div>
          </Panel>

          <Panel eyebrow="Quality gate" title="First-pass yield" action={<PanelIcon icon={<ShieldCheck className="h-5 w-5" />} />}>
            <div className="mt-5 flex items-end justify-between">
              <span className="text-5xl font-black tracking-tight text-slate-900">{yieldRate ? `${yieldRate}%` : '—'}</span>
              <span className="mb-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10px] font-black text-emerald-700">Target 99%</span>
            </div>
            <div className="mt-6 h-3 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.min(100, yieldRate)}%` }} />
            </div>
            <p className="mt-3 text-xs text-slate-500">
              {Number(quality.quarantinedCount || inventory.quarantinedCells || 0).toLocaleString()} items require quality review.
            </p>
          </Panel>

          <Panel eyebrow="Component readiness" title="Controllers on hand" action={<PanelIcon icon={<Cpu className="h-5 w-5" />} />}>
            <div className="mt-5 grid grid-cols-2 gap-3">
              {[['BMS', controller.availableBms, controller.assignedBms, controller.totalBms], ['BMU', controller.availableBmu, controller.assignedBmu, controller.totalBmu]].map(([label, value, assigned, total]) => (
                <div key={String(label)} className="rounded-xl border border-slate-200/80 bg-slate-50 p-4">
                  <span className="text-xs font-black text-slate-500">{label}</span>
                  <strong className="mt-2 block text-2xl font-black text-slate-900">{Number(value || 0).toLocaleString()}</strong>
                  <span className="text-[10px] text-slate-400">available of {Number(total || 0).toLocaleString()} total</span>
                  <span className="mt-1 block text-[10px] font-bold text-emerald-700">{Number(assigned || 0).toLocaleString()} assigned</span>
                </div>
              ))}
            </div>
          </Panel>

          <Panel eyebrow="Line routing" title="Six production gates" action={<PanelIcon icon={<Zap className="h-5 w-5" />} />}>
            <div className="mt-4 grid grid-cols-2 gap-2">
              {pipeline.map(([number, label, view]) => (
                <button
                  key={number}
                  type="button"
                  onClick={() => setActiveView(view as any)}
                  className="flex items-center gap-2 rounded-xl border border-slate-200/80 p-2.5 text-left hover:border-emerald-400 hover:bg-emerald-50/70 transition-colors"
                >
                  <span className="font-mono text-[10px] font-black text-emerald-700">{number}</span>
                  <span className="text-[11px] font-bold text-slate-700">{label}</span>
                </button>
              ))}
            </div>
          </Panel>
        </section>

        {/* Live WIP & Operational Health */}
        <section className="grid grid-cols-1 gap-5 xl:grid-cols-[1.5fr,1fr]">
          <Panel
            eyebrow="Needs attention"
            title={`Live WIP / ${Number(inventory.inProcessBatteries || 0)} in process`}
            action={
              <button type="button" onClick={() => setActiveView('production')} className="text-xs font-bold text-emerald-700 hover:text-emerald-800">
                View all <ArrowUpRight className="inline h-3.5 w-3.5" />
              </button>
            }
          >
            <div className="mt-4 space-y-2">
              {recentBatteries.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 p-8 text-center">
                  <Layers className="mx-auto h-7 w-7 text-slate-300" />
                  <p className="mt-2 text-xs font-bold text-slate-600">No active packs on the floor</p>
                  <button type="button" onClick={() => setActiveView('planning')} className="mt-3 rounded-xl bg-emerald-600 px-3.5 py-2 text-[11px] font-bold text-white hover:bg-emerald-700 transition-colors">
                    Create production order
                  </button>
                </div>
              ) : (
                recentBatteries.map((battery: any) => (
                  <div key={battery.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 p-3 hover:border-emerald-300 hover:bg-slate-50/70 transition-colors">
                    <button type="button" onClick={() => { setActiveBatteryId(battery.id); setActiveView('production'); }} className="min-w-0 flex-1 text-left">
                      <span className="block truncate font-mono text-xs font-black text-slate-900">{battery.serialNumber}</span>
                      <span className="mt-1 block text-[11px] text-slate-500">{String(battery.currentStep || 'NOT STARTED').replace(/_/g, ' ')}</span>
                    </button>
                    <div className="w-24">
                      <div className="text-right text-[10px] font-black text-slate-600">{battery.progressPercent ?? 0}%</div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                        <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.min(100, Number(battery.progressPercent) || 0)}%` }} />
                      </div>
                    </div>
                    <button type="button" onClick={() => { setActiveBatteryId(battery.id); setActiveView('workflow-pack'); }} className="rounded-lg p-2 text-slate-400 hover:bg-emerald-50 hover:text-emerald-700" title="Edit battery">
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button type="button" onClick={() => void deleteBattery(battery)} className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title="Delete battery">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </Panel>

          <Panel eyebrow="Operational health" title="At a glance" action={<PanelIcon icon={<Activity className="h-5 w-5" />} />}>
            <div className="mt-4 divide-y divide-slate-100">
              {[['Quality review', `${Number(quality.quarantinedCount || 0)} open`, false], ['Scheduled batches', `${Number(stats.orders?.total || 0)} total`, false], ['Completed batches', `${Number(stats.orders?.completed || 0)} total`, true]].map(([label, value, online]) => (
                <div key={String(label)} className="flex items-center justify-between py-3.5">
                  <span className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                    <i className={`h-2 w-2 rounded-full ${online ? 'bg-emerald-500' : 'bg-slate-300'}`} />
                    {label}
                  </span>
                  <b className={`text-xs font-black ${online ? 'text-emerald-700' : 'text-slate-900'}`}>{value}</b>
                </div>
              ))}
            </div>
          </Panel>
        </section>

        {/* Stage Attention Row */}
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Panel eyebrow="Needs attention" title="Module assembly" action={<PanelIcon icon={<Layers className="h-5 w-5" />} />}>
            <div className="mt-4 space-y-2">
              {moduleProgressRows.filter(row => !['SOLD', 'IN RACK'].includes(row.label.toUpperCase())).length === 0 ? (
                <p className="py-5 text-center text-xs text-slate-400">No module assembly work in progress</p>
              ) : (
                moduleProgressRows.filter(row => !['SOLD', 'IN RACK'].includes(row.label.toUpperCase())).map(row => (
                  <div key={row.label} className="flex items-center justify-between rounded-xl border border-slate-200/80 px-3 py-2 text-xs">
                    <span className="min-w-0 flex-1 truncate font-semibold text-slate-600">{row.label}</span>
                    <b className="mr-2 font-mono text-slate-900">{row.value.toLocaleString()}</b>
                    <button type="button" onClick={() => setActiveView('workflow-module')} className="rounded-lg p-1 text-slate-400 hover:bg-emerald-50 hover:text-emerald-700" title="Edit module assembly">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" disabled className="rounded-lg p-1 text-slate-300" title="Delete requires an individual module">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </Panel>

          <Panel eyebrow="Needs attention" title="Pack assembly" action={<PanelIcon icon={<Factory className="h-5 w-5" />} />}>
            <div className="mt-4 space-y-2">
              <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50 px-3 py-2 text-xs">
                <span className="font-semibold text-slate-600">Packs in process</span>
                <b className="font-mono text-slate-900">{Number(inventory.inProcessBatteries || 0).toLocaleString()}</b>
              </div>
              {recentBatteries.slice(0, 4).map((battery: any) => (
                <div key={battery.id} className="flex items-center gap-2 rounded-xl border border-slate-200/80 px-3 py-2 text-xs">
                  <span className="min-w-0 flex-1 truncate font-mono text-slate-700">{battery.serialNumber}</span>
                  <span className="shrink-0 font-bold text-emerald-700">{Number(battery.progressPercent || 0)}%</span>
                  <button type="button" onClick={() => { setActiveBatteryId(battery.id); setActiveView('workflow-pack'); }} className="rounded-lg p-1 text-slate-400 hover:bg-emerald-50 hover:text-emerald-700" title="Edit battery pack">
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" onClick={() => void deleteBattery(battery)} className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title="Delete battery pack">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </Panel>

          <Panel eyebrow="Needs attention" title="Rack assembly" action={<PanelIcon icon={<PackageCheck className="h-5 w-5" />} />}>
            <div className="mt-4 space-y-2">
              {rackProgressRows.filter(row => !['SOLD', 'IN_STOCK'].includes(row.label.toUpperCase())).length === 0 ? (
                <p className="py-5 text-center text-xs text-slate-400">No rack assembly work in progress</p>
              ) : (
                rackProgressRows.filter(row => !['SOLD', 'IN_STOCK'].includes(row.label.toUpperCase())).map(row => (
                  <div key={row.label} className="flex items-center justify-between rounded-xl border border-slate-200/80 px-3 py-2 text-xs">
                    <span className="min-w-0 flex-1 truncate font-semibold text-slate-600">{row.label}</span>
                    <b className="mr-2 font-mono text-slate-900">{row.value.toLocaleString()}</b>
                    <button type="button" onClick={() => setActiveView('rack-assembly')} className="rounded-lg p-1 text-slate-400 hover:bg-emerald-50 hover:text-emerald-700" title="Edit rack assembly">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" disabled className="rounded-lg p-1 text-slate-300" title="Delete requires an individual rack">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </Panel>
        </section>

        {/* Lifecycle Progress Breakdown */}
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <ProgressPanel
            eyebrow="Module progress"
            title={`${moduleProgressTotal.toLocaleString()} modules by stage`}
            icon={<PanelIcon icon={<Layers className="h-5 w-5" />} />}
            rows={moduleProgressRows}
            color="bg-emerald-500"
            emptyLabel="No module progress data"
          />
          <ProgressPanel
            eyebrow="Rack & cabinet progress"
            title={`${rackProgressTotal.toLocaleString()} racks in lifecycle`}
            icon={<PanelIcon icon={<PackageCheck className="h-5 w-5" />} />}
            rows={rackProgressRows}
            color="bg-emerald-700"
            emptyLabel="No rack progress data"
            footer={rackCapacityRows.filter((row: any) => row.value > 0).map((row: any) => `${row.label}: ${row.value}`).join(' · ') || 'No racks recorded'}
          />
        </section>
      </div>
    </div>
  );
};

function PanelIcon({ icon }: { icon: React.ReactNode }) {
  return <div className="p-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 shrink-0">{icon}</div>;
}

function HeroMetric({ label, value, accent = 'text-white' }: { label: string; value: string; accent?: string }) {
  return (
    <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-4 py-3">
      <p className="text-[9px] font-black uppercase tracking-[0.16em] text-slate-400">{label}</p>
      <p className={`mt-1 text-sm font-black ${accent}`}>{value}</p>
    </div>
  );
}

function Panel({ eyebrow, title, action, children }: { eyebrow: string; title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <article className="studio-card-hover rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 hover:border-slate-300"><div className="flex items-start justify-between gap-4"><div><p className="text-[10px] font-black uppercase tracking-[0.16em] text-emerald-700">{eyebrow}</p><h2 className="mt-1 text-base font-black tracking-tight text-slate-900">{title}</h2></div>{action}</div>{children}</article>;
}

function ProgressPanel({ eyebrow, title, icon, rows, color, emptyLabel, footer }: { eyebrow: string; title: string; icon: React.ReactNode; rows: Array<{ label: string; value: number }>; color: string; emptyLabel: string; footer?: string }) {
  const total = Math.max(1, rows.reduce((sum, row) => sum + row.value, 0));
  return <Panel eyebrow={eyebrow} title={title} action={icon}><div className="mt-5 space-y-3">{rows.length === 0 ? <div className="py-8 text-center text-xs text-slate-400">{emptyLabel}</div> : rows.map(row => <div key={row.label}><div className="mb-1 flex items-center justify-between gap-3 text-xs"><span className="font-semibold capitalize text-slate-600">{row.label}</span><b className="font-mono text-slate-900">{row.value.toLocaleString()}</b></div><div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${color} transition-all duration-500`} style={{ width: `${Math.min(100, (row.value / total) * 100)}%` }} /></div></div>)}</div>{footer && <div className="mt-4 border-t border-slate-100 pt-3 text-[10px] font-semibold text-slate-400">Capacity mix: {footer}</div>}</Panel>;
}
