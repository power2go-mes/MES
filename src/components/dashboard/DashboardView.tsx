import React, { useEffect, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import logoImg from '../../assets/power2go-logo.png';
import { useApp } from '../../context/AppContext';
import { api } from '../../services/api';
import { RetryState } from '../common/RetryState';
import {
  Activity, AlertTriangle, ArrowUpRight, Boxes, ChevronRight, PackageCheck,
  Cpu, Factory, Layers, Pencil, RefreshCw, ShieldCheck, Trash2,
  Sparkles, Zap,
} from 'lucide-react';

const localDateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const pipeline = [
  ['01', 'Receiving', 'supplier'], ['02', 'Cell testing', 'production'],
  ['03', 'Cell matching', 'production'], ['04', 'Module build', 'production'],
  ['05', 'Pack assembly', 'production'], ['06', 'Final release', 'production'],
] as const;

export const DashboardView: React.FC = () => {
  const { setActiveView, setActiveBatteryId, refreshKey, confirmAction, addNotification } = useApp();
  const [stats, setStats] = useState<any | null>(null);
  const [fastSummary, setFastSummary] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportingPdf, setExportingPdf] = useState(false);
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
  const [selectedProductionMonth, setSelectedProductionMonth] = useState(() => localDateKey(new Date()).slice(0, 7));
  const [productionMode, setProductionMode] = useState<'month' | 'day'>('month');
  const [selectedProductionDay, setSelectedProductionDay] = useState(() => localDateKey(new Date()));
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

  if (loadError && !stats) return <RetryState title="Dashboard unavailable" message={loadError} onRetry={loadStats} />;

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
  const dataQuality = stats.dataQuality;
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
  const rackCapacities = [25, 45, 60, 67.5, 75];
  const rackCountByCapacity = new Map<number, number>();
  (stats.rackStatusBuckets || []).forEach((row: any) => {
    (row.rackTypes || []).forEach((rackType: any) => {
      const match = String(rackType.rackType || '').match(/^(?:RACK|CABINET)_(\d+(?:\.\d+)?)KWH$/i);
      const rawCapacity = match ? Number(match[1]) : 0;
      // RACK_70KWH is the legacy code for the 67.5 kWh cabinet.
      const capacity = rawCapacity === 70 ? 67.5 : rawCapacity;
      if (capacity > 0) {
        rackCountByCapacity.set(capacity, (rackCountByCapacity.get(capacity) || 0) + Math.max(0, Number(rackType.value) || 0));
      }
    });
  });
  const allCapacities = Array.from(new Set([...rackCapacities, ...Array.from(rackCountByCapacity.keys())])).sort((a, b) => a - b);
  const rackCapacityRows = allCapacities
    .filter(cap => rackCapacities.includes(cap) || (rackCountByCapacity.get(cap) || 0) > 0)
    .map(capacity => ({
      label: `${capacity} kWh ${capacity <= 25 ? 'rack' : 'cabinet'}`,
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
  const selectedDayHourly = (Array.isArray(stats.productionHourlyTrend) ? stats.productionHourlyTrend : []).filter((point: any) => String(point.label) === selectedProductionDay);
  const hourlyProduction = Array.from({ length: 24 }, (_, hour) => {
    const point = selectedDayHourly.find((item: any) => Number(item.hour) === hour) || {};
    return { ...point, label: `${String(hour).padStart(2, '0')}:00`, hour, moduleAssembly: Number(point.moduleAssembly) || 0, laserWelding: Number(point.laserWelding) || 0, packAssembled: Number(point.packAssembled) || 0, rackAssembled: Number(point.rackAssembled) || 0, kwh: Number(point.kwh) || 0 };
  });
  const monthStart = new Date(`${selectedProductionMonth}-01T00:00:00`); const monthDays = Number.isNaN(monthStart.getTime()) ? 0 : new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0).getDate();
  const chartMonth = Array.from({ length: monthDays }, (_, index) => { const day = `${selectedProductionMonth}-${String(index + 1).padStart(2, '0')}`; const source = dailyProductionTrend.find((point: any) => String(point.label) === day) || {}; return { label: day, moduleAssembly: Number(source.moduleAssembly) || 0, laserWelding: Number(source.laserWelding) || 0, packAssembled: Number(source.packAssembled) || 0, rackAssembled: Number(source.rackAssembled) || 0, kwh: Number(source.kwh) || 0 }; });
  const chartProduction = productionMode === 'day' ? hourlyProduction : chartMonth;
  const today = localDateKey(new Date());
  const tableProduction = productionMode === 'day' ? chartProduction : chartProduction.filter((row: any) => selectedProductionMonth !== today.slice(0, 7) || String(row.label) <= today);
  const productionSeries = [
    ['moduleAssembly', '#1687D9', 'Module assembly'],
    ['laserWelding', '#63D3EA', 'Laser welding'],
    ['packAssembled', '#F9DF0A', 'Pack assembled'],
    ['rackAssembled', '#16A34A', 'Rack assembled'],
    ['kwh', '#7046C8', 'kWh'],
  ] as const;
  const countMax = Math.max(1, ...chartProduction.map((row: any) => Math.max(...productionSeries.filter(([key]) => key !== 'kwh' && !hiddenProductionSeries.includes(key)).map(([key]) => Number(row[key]) || 0), 0)));
  const kwhMax = Math.max(1, ...chartProduction.map((row: any) => Number(row.kwh) || 0));
  const axisMax = Math.max(10, Math.ceil(countMax / 10) * 10);
  const kwhAxisMax = Math.max(10, Math.ceil(kwhMax / 10) * 10);
  const axisTicks = Array.from({ length: axisMax / 10 + 1 }, (_, index) => index * 10);
  const kwhAxisTicks = Array.from({ length: kwhAxisMax / 10 + 1 }, (_, index) => index * 10);
  const exportProductionPdf = async () => {
    if (!productionChartRef.current) return;
    setExportingPdf(true);
    // Let React paint the loading state before generating the PDF.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    try {
      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const margin = 10;
      const width = 297 - margin * 2;
      const generatedAt = new Date().toLocaleString('en-PK', { dateStyle: 'medium', timeStyle: 'short' });
      const monthLabel = new Date(`${selectedProductionMonth}-01T00:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      const totals = chartProduction.reduce((sum: any, row: any) => ({ module: sum.module + Number(row.moduleAssembly || 0), welding: sum.welding + Number(row.laserWelding || 0), pack: sum.pack + Number(row.packAssembled || 0), rack: sum.rack + Number(row.rackAssembled || 0), kwh: sum.kwh + Number(row.kwh || 0) }), { module: 0, welding: 0, pack: 0, rack: 0, kwh: 0 });
      const todayRow = chartProduction.find((row: any) => String(row.label) === today) || {};
      const logoProperties = doc.getImageProperties(logoImg); const logoWidth = 56.25; const logoHeight = Math.min(16, logoWidth * (logoProperties.height / logoProperties.width));
      doc.addImage(logoImg, 'PNG', (297 - logoWidth) / 2, 5, logoWidth, logoHeight, undefined, 'FAST');
      doc.setTextColor('#0f172a'); doc.setFontSize(17); doc.text('Production Report', 148.5, 23, { align: 'center' });
      doc.setFontSize(9); doc.setTextColor('#64748b'); doc.text(`${monthLabel}  |  Generated ${generatedAt}`, 148.5, 29, { align: 'center' });
      doc.setFillColor('#f0fdf4'); doc.roundedRect(240, 35, 47, 14, 2, 2, 'F'); doc.setTextColor('#15803d'); doc.setFontSize(7); doc.text(`Today: ${Number(todayRow.kwh || 0)} kWh`, 263.5, 43, { align: 'center' });
      const cardLabels = [['Modules', totals.module], ['Welded', totals.welding], ['Packs', totals.pack], ['Racks', totals.rack], ['Energy', `${totals.kwh} kWh`]] as const;
      cardLabels.forEach(([label, value], index) => { const x = margin + index * 45; doc.setFillColor('#f8fafc'); doc.roundedRect(x, 35, 42, 14, 2, 2, 'F'); doc.setTextColor('#64748b'); doc.setFontSize(7); doc.text(label, x + 2, 40); doc.setTextColor('#0f172a'); doc.setFontSize(10); doc.text(String(value), x + 2, 46); });
      const chartX = margin; const chartY = 68; const chartW = width; const chartH = 100;
      const vectorSeries = productionSeries.filter(([key]) => !hiddenProductionSeries.includes(key));
      doc.setFontSize(7); doc.setDrawColor('#e2e8f0'); doc.setTextColor('#94a3b8');
      for (let line = 0; line <= 5; line += 1) {
        const y = chartY + chartH - (line / 5) * chartH;
        doc.line(chartX, y, chartX + chartW, y);
        doc.text(String(Math.round(axisMax * line / 5)), chartX + 2, y - 1);
        doc.text(String(Math.round(kwhAxisMax * line / 5)), chartX + chartW - 2, y - 1, { align: 'right' });
      }
      doc.setTextColor('#64748b'); doc.text('Units', chartX + 2, chartY - 9); doc.text('kWh', chartX + chartW - 2, chartY - 9, { align: 'right' });
      const vectorSlot = chartW / Math.max(1, chartProduction.length);
      const vectorBarWidth = Math.max(1.2, Math.min(4, vectorSlot / Math.max(1, vectorSeries.length + 2)));
      chartProduction.forEach((row: any, index: number) => {
        const groupWidth = vectorSeries.length * vectorBarWidth;
        const groupStart = chartX + index * vectorSlot + (vectorSlot - groupWidth) / 2;
        vectorSeries.forEach(([key, color], seriesIndex) => {
          const value = Number(row[key]) || 0;
          const scaleMax = key === 'kwh' ? kwhAxisMax : axisMax;
          const barHeight = (value / scaleMax) * chartH;
          const hex = color.replace('#', '');
          doc.setFillColor(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16));
          if (barHeight > 0) doc.rect(groupStart + seriesIndex * vectorBarWidth, chartY + chartH - barHeight, vectorBarWidth - 0.35, barHeight, 'F');
        });
        const rawLabel = String(row.label);
        const label = /^\d{4}-\d{2}-\d{2}$/.test(rawLabel) ? String(Number(rawLabel.slice(8))) : rawLabel;
        doc.setTextColor('#64748b'); doc.setFontSize(6); doc.text(label, chartX + index * vectorSlot + vectorSlot / 2, chartY + chartH + 5, { align: 'center' });
      });
      let vectorLegendX = chartX; const vectorLegendY = chartY + chartH + 13;
      vectorSeries.forEach(([key, color, name]) => { const hex = color.replace('#', ''); doc.setFillColor(parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)); doc.rect(vectorLegendX, vectorLegendY - 3, 3, 3, 'F'); doc.setTextColor('#475569'); doc.text(name, vectorLegendX + 5, vectorLegendY); vectorLegendX += doc.getTextWidth(name) + 16; });
      doc.setDrawColor('#cbd5e1'); doc.line(margin, 154, 287, 154);
      
      doc.addPage();
      doc.setTextColor('#0f172a'); doc.setFontSize(15); doc.text(`Daily Production Detail · ${monthLabel}`, margin, 14);
      const tableW = 260; const tableX = (297 - tableW) / 2; const tableY = 20; const rowH = 5.2; const columns = [tableX, tableX + 60, tableX + 105, tableX + 150, tableX + 195, tableX + 230, tableX + tableW];
      doc.setFillColor('#0f766e'); doc.rect(tableX, tableY, tableW, 8, 'F'); doc.setTextColor('#ffffff'); doc.setFontSize(8); ['Date', 'Modules', 'Welding', 'Packs', 'Racks', 'kWh'].forEach((label, index) => doc.text(label, (columns[index] + columns[index + 1]) / 2, tableY + 5, { align: 'center' }));
      chartProduction.forEach((row: any, index: number) => { const y = tableY + 8 + index * rowH; const label = /^\d{4}-\d{2}-\d{2}$/.test(String(row.label)) ? new Date(`${row.label}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : String(row.label); if (index % 2 === 0) { doc.setFillColor('#f8fafc'); doc.rect(tableX, y, tableW, rowH, 'F'); } doc.setDrawColor('#e2e8f0'); doc.line(tableX, y + rowH, tableX + tableW, y + rowH); doc.setTextColor('#334155'); doc.setFontSize(8); doc.text(label, (columns[0] + columns[1]) / 2, y + 3.5, { align: 'center' }); [row.moduleAssembly, row.laserWelding, row.packAssembled, row.rackAssembled, row.kwh].forEach((value: any, valueIndex: number) => doc.text(String(value || 0), (columns[valueIndex + 1] + columns[valueIndex + 2]) / 2, y + 3.5, { align: 'center' })); });
      const tableBottom = tableY + 8 + chartProduction.length * rowH; doc.setDrawColor('#cbd5e1'); doc.rect(tableX, tableY, tableW, tableBottom - tableY); columns.slice(1, -1).forEach(column => doc.line(column, tableY, column, tableBottom));
      doc.save(`power2go-production-${selectedProductionMonth}.pdf`);
    } catch (error) {
      console.error('Production PDF export failed:', error);
      addNotification('error', 'Export failed', 'Unable to export the production graph. Please try again.');
    } finally {
      setExportingPdf(false);
    }
  };

  const deleteBattery = async (battery: any) => {
    if (!await confirmAction('Delete battery?', `Delete ${battery.serialNumber}? Its reserved cells and controllers will return to inventory.`, 'Delete')) return;
    try { await api.deleteBattery(battery.id); await loadStats(); }
    catch (error: any) { setLoadError(error?.message || 'Unable to delete battery.'); }
  };

  return (
    <div className="dashboard-view flex-1 bg-slate-50 px-4 py-5 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-[1500px] space-y-5">
        {dataQuality?.status === 'partial' && <div role="status" className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div className="text-xs"><p className="font-black">Some dashboard data is unavailable</p><p className="mt-1">{dataQuality.failedSections.join(', ')} could not be refreshed. Previous values may be stale.</p></div></div>}
        {loadError && <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900"><span>Dashboard refresh failed. Existing values are still shown. {loadError}</span><button type="button" onClick={() => void loadStats()} className="shrink-0 rounded-lg border border-amber-300 px-3 py-1.5 font-bold">Retry</button></div>}


        {/* Production Rhythm & Inventory Composition */}
        <section className="grid grid-cols-1 gap-5">
          <Panel eyebrow="Production" title="Production" action={<div className="flex w-full flex-wrap items-center gap-1.5 pb-1 sm:w-auto sm:justify-end"><div className="flex shrink-0 rounded-md bg-slate-100 p-0.5">{(['month', 'day'] as const).map(mode => <button key={mode} type="button" onClick={() => setProductionMode(mode)} className={`rounded px-2 py-1 text-[9px] font-bold capitalize ${productionMode === mode ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-500'}`}>{mode}</button>)}</div><label className="flex shrink-0 items-center gap-1 text-[10px] font-semibold text-slate-500"><span>{productionMode === 'day' ? 'Date' : 'Month'}</span><input aria-label={productionMode === 'day' ? 'Production date' : 'Production month'} type={productionMode === 'day' ? 'date' : 'month'} value={productionMode === 'day' ? selectedProductionDay : selectedProductionMonth} onChange={event => productionMode === 'day' ? setSelectedProductionDay(event.target.value) : setSelectedProductionMonth(event.target.value)} className="w-[132px] rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[10px] font-semibold text-slate-700" /></label><button type="button" disabled={exportingPdf} onClick={() => void exportProductionPdf()} className="shrink-0 rounded-md bg-emerald-600 px-2.5 py-1 text-[10px] font-bold text-white hover:bg-emerald-700">{exportingPdf ? <span className="inline-flex items-center gap-1"><RefreshCw className="h-3 w-3 animate-spin" />Exporting...</span> : 'Export PDF'}</button></div>}>
            <div ref={productionChartRef} className="mt-6 border-b border-slate-100 bg-white px-1 pb-3">
              <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 px-2 pb-1">{productionSeries.map(([key, color, label]) => <button key={key} type="button" onClick={() => setHiddenProductionSeries(current => current.includes(key) ? current.filter(item => item !== key) : [...current, key])} className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold transition ${hiddenProductionSeries.includes(key) ? 'text-slate-400 line-through' : 'text-slate-600 hover:text-slate-900'}`}><i className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: hiddenProductionSeries.includes(key) ? '#cbd5e1' : color }} />{label}</button>)}</div>
              <ProductionGraph rows={chartProduction} series={productionSeries} hiddenSeries={hiddenProductionSeries} axisMax={axisMax} axisTicks={axisTicks} kwhAxisMax={kwhAxisMax} kwhAxisTicks={kwhAxisTicks} today={today} selectedDay={selectedProductionDay} />
            </div>
            {tableProduction.length > 0 && <div className="mt-4 overflow-hidden rounded-xl border border-slate-200">
              <table className="w-full min-w-0 table-fixed border-collapse text-left text-[9px] sm:table-auto sm:text-xs">
                <caption className="sr-only">Production chart data</caption>
                <thead className="bg-slate-50 text-[10px] font-black uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="whitespace-nowrap px-3 py-2.5">{productionMode === 'day' ? 'Time' : 'Date'}</th>
                    <th className="whitespace-nowrap px-1.5 py-2.5 sm:px-3">Module</th>
                    <th className="whitespace-nowrap px-1.5 py-2.5 sm:px-3">Welding</th>
                    <th className="whitespace-nowrap px-1.5 py-2.5 sm:px-3">Pack</th>
                    <th className="whitespace-nowrap px-1.5 py-2.5 sm:px-3">Rack</th>
                    <th className="whitespace-nowrap px-1.5 py-2.5 sm:px-3">kWh</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white text-slate-700">
                  {tableProduction.map((row: any) => <tr key={`table-${row.label}`} className="hover:bg-slate-50">
                    <td className="whitespace-nowrap px-3 py-2 font-semibold text-slate-900">{productionMode === 'day' ? row.label : String(row.label).slice(8)}</td>
                    <td className="px-3 py-2">{Number(row.moduleAssembly) || 0}</td>
                    <td className="px-3 py-2">{Number(row.laserWelding) || 0}</td>
                    <td className="px-3 py-2">{Number(row.packAssembled) || 0}</td>
                    <td className="px-3 py-2">{Number(row.rackAssembled) || 0}</td>
                    <td className="px-3 py-2">{Number(row.kwh) || 0}</td>
                  </tr>)}
                </tbody>
              </table>
            </div>}
          </Panel>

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

const ProductionGraph = React.memo(function ProductionGraph({ rows, series, hiddenSeries, axisMax, axisTicks, kwhAxisMax, kwhAxisTicks, today, selectedDay }: {
  rows: any[];
  series: readonly (readonly [string, string, string])[];
  hiddenSeries: string[];
  axisMax: number;
  axisTicks: number[];
  kwhAxisMax: number;
  kwhAxisTicks: number[];
  today: string;
  selectedDay: string;
}) {
  const [zoom, setZoom] = useState(1);
  const [hoveredRow, setHoveredRow] = useState<string | null>(null);
  const [tooltipPosition, setTooltipPosition] = useState({ x: 0, y: 0 });
  const updateTooltipPosition = (clientX: number, clientY: number) => setTooltipPosition({
    x: Math.max(12, Math.min(window.innerWidth - 12, clientX)),
    y: Math.max(12, Math.min(window.innerHeight - 12, clientY)),
  });
  const zoomFrame = useRef<number | null>(null);
  const handleWheel = (event: React.WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (zoomFrame.current !== null) return;
    const direction = event.deltaY < 0 ? 0.1 : -0.1;
    zoomFrame.current = window.requestAnimationFrame(() => {
      setZoom(current => Math.min(2.5, Math.max(1, Number((current + direction).toFixed(2)))));
      zoomFrame.current = null;
    });
  };
  if (rows.length === 0) return <div className="grid h-56 place-items-center text-xs text-slate-400">No production data for this period</div>;
  const visibleSeries = series.filter(([key]) => !hiddenSeries.includes(key));
  return <div className="w-full overflow-x-auto overflow-y-hidden overscroll-none" onWheelCapture={handleWheel}>
    <div className="w-full" style={{ minWidth: rows.length > 12 ? 720 : undefined }}>
      <div className="relative h-[360px] min-w-[720px] overflow-visible border-b border-l border-slate-200 pl-10 pb-8 sm:h-96 sm:pl-12" style={{ overscrollBehavior: 'none', touchAction: 'none' }}>
        <span className="pointer-events-none absolute left-1 top-1 text-[10px] font-semibold text-slate-400">Units</span><span className="pointer-events-none absolute right-1 top-1 text-[10px] font-semibold text-slate-400">kWh</span>
        {axisTicks.map(tick => <div key={tick} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-slate-100" style={{ bottom: `${8 + (tick / axisMax) * 88}%` }}><span className="absolute left-1 -top-2 z-10 w-7 bg-white/90 text-left text-[10px] font-medium leading-4 text-slate-400">{tick}</span></div>)}
        {kwhAxisTicks.map(tick => <span key={`kwh-${tick}`} className="pointer-events-none absolute right-1 z-10 w-7 bg-white/90 text-right text-[10px] font-medium leading-4 text-slate-400" style={{ bottom: `${8 + (tick / kwhAxisMax) * 88}%` }}>{tick}</span>)}
        <div className="relative flex h-full gap-1 px-1 pt-2 sm:gap-2" style={{ width: `${zoom * 100}%` }}>
          {rows.map((row, rowIndex) => {
            const rawLabel = String(row.label);
            const isDate = /^\d{4}-\d{2}-\d{2}$/.test(rawLabel);
            const isToday = rawLabel === today;
            const displayLabel = isDate ? new Date(`${rawLabel}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : rawLabel;
            const showLabel = rows.length <= 20 || rowIndex % 2 === 0 || isToday;
            return <div key={row.label} className="group relative flex h-full min-w-0 flex-1 items-end justify-center gap-px rounded-t-md sm:gap-0.5" onMouseEnter={() => setHoveredRow(rawLabel)} onMouseMove={event => updateTooltipPosition(event.clientX, event.clientY)} onTouchStart={event => { const touch = event.touches[0]; if (touch) { setHoveredRow(rawLabel); updateTooltipPosition(touch.clientX, touch.clientY); } }} onMouseLeave={() => setHoveredRow(null)}>
              {visibleSeries.map(([key, color, name]) => { const value = Number(row[key]) || 0; const scaleMax = key === 'kwh' ? kwhAxisMax : axisMax; return <div key={key} className="relative h-full min-w-0 flex-1 rounded-t-sm transition-opacity group-hover:opacity-90" style={{ height: `${Math.max(value ? 2 : 0, (value / scaleMax) * 100)}%`, backgroundColor: color }} />; })}
              {hoveredRow === rawLabel && <div className="pointer-events-none fixed z-50 w-52 max-w-[calc(100vw-24px)] rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-[10px] text-slate-700 shadow-xl" style={{ left: tooltipPosition.x, top: tooltipPosition.y, transform: 'translate(-50%, calc(-100% - 12px))' }}>
                <p className="mb-1 font-bold text-emerald-700">{isDate ? displayLabel : `${selectedDay} · ${displayLabel}`}{isToday ? ' · Today' : ''}</p>
                {visibleSeries.map(([key, color, name]) => { const value = Number(row[key]) || 0; const unit = key === 'kwh' ? 'kWh' : value === 1 ? 'unit' : 'units'; return <p key={key} className="flex items-center justify-between gap-3"><span><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: color }} />{name}</span><b>{value} {unit}</b></p>; })}
              </div>}
              {showLabel && <span className={`absolute bottom-[-20px] whitespace-nowrap text-[8px] sm:text-[9px] ${isToday ? 'font-black text-emerald-700' : 'text-slate-400'}`}><span className="sm:hidden">{isDate ? Number(rawLabel.slice(8)) : displayLabel}</span><span className="hidden sm:inline">{displayLabel}</span>{isToday ? ' · Today' : ''}</span>}
            </div>;
          })}
        </div>
      </div>
    </div>
  </div>;
});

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
