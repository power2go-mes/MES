import React, { useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowDown, ArrowRight, BatteryCharging, CalendarDays, Check, CheckCircle2,
  ClipboardCheck, Container, Factory, Fullscreen, Gauge, HardHat, Minimize,
  Layers3, Package, PackageCheck, RefreshCw, ShieldCheck, Truck, Warehouse,
  Wrench, Zap,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import {
  FLOOR_MONITORING_KPIS, FLOOR_MONITORING_STATIONS, FLOOR_MONITORING_SUMMARIES,
  type DemoMetric, type DemoStation,
} from './floorMonitoringDemoData';

const stationIcons = {
  container: Container,
  issue: Truck,
  testing: Activity,
  module: Layers3,
  welding: Zap,
  pack: BatteryCharging,
  qc: ShieldCheck,
  rack: PackageCheck,
  fat: ClipboardCheck,
} as const;

const kpiIcons = {
  cells: Layers3,
  floor: Package,
  module: Layers3,
  pack: BatteryCharging,
  rack: Warehouse,
  efficiency: Gauge,
} as const;

const metricTone: Record<NonNullable<DemoMetric['tone']>, string> = {
  default: 'text-slate-800',
  success: 'text-emerald-700',
  warning: 'text-amber-600',
  danger: 'text-red-600',
};

const StationCard: React.FC<{ station: DemoStation; fullscreen: boolean }> = ({ station, fullscreen }) => {
  const Icon = stationIcons[station.icon];
  const warning = station.status === 'Warning';

  return (
    <article className={`flex h-full min-w-0 flex-col rounded-2xl border border-slate-200 bg-white shadow-sm ${fullscreen ? 'p-2.5 2xl:p-2 min-[2500px]:p-4' : 'p-3 sm:p-3.5'}`}>
      <header className={`flex min-w-0 items-center gap-2 ${fullscreen ? 'mb-1.5' : 'mb-2'}`}>
        <span className={`flex shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-sm font-black text-white shadow-sm ${fullscreen ? 'h-7 w-8' : 'h-8 w-9'}`}>{station.number}</span>
        <Icon className="h-5 w-5 shrink-0 text-emerald-700" />
        <h2 className="min-w-0 flex-1 text-[13px] font-black leading-tight text-slate-900">{station.name}</h2>
        <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[9px] font-bold ${warning ? 'border-amber-300 bg-amber-50 text-amber-700' : 'border-emerald-300 bg-emerald-50 text-emerald-700'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${warning ? 'bg-amber-500' : 'bg-emerald-500'}`} />{station.status}
        </span>
      </header>

      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(112px,0.42fr)] gap-2.5">
        <div className="min-w-0 space-y-1.5 text-[10px] leading-[1.35]">
          <div className="grid grid-cols-[53px_minmax(0,1fr)] gap-1.5 rounded-lg bg-slate-50 px-2 py-1">
            <span className="font-bold text-emerald-700">Input</span>
            <span className="break-words text-slate-700">{station.input}</span>
          </div>
          <div className="rounded-lg border border-slate-100 px-2 py-1">
            <div className="mb-1 font-bold text-emerald-700">Key Checks</div>
            <ul className="space-y-0.5">
              {station.checks.map((check) => (
                <li key={check} className="flex items-start gap-1.5 text-slate-700">
                  <Check className="mt-px h-3 w-3 shrink-0 text-emerald-700" />
                  <span className="min-w-0 break-words">{check}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <aside className={`min-w-0 rounded-xl bg-slate-50 ${fullscreen ? 'p-1.5' : 'p-2'}`}>
          <h3 className="text-[10px] font-black text-emerald-700">Today</h3>
          <p className={`mb-1.5 truncate font-semibold text-slate-500 ${fullscreen ? 'text-[9px]' : 'text-[8px]'}`}>{station.number === '01' ? station.unit : `· ${station.unit}`}</p>
          <dl className={fullscreen ? 'space-y-0.5' : 'space-y-1.5'}>
            {station.metrics.map((metric) => (
              <div key={metric.label} className={`flex min-w-0 items-center justify-between gap-1 border-b border-slate-200/70 last:border-0 ${fullscreen ? 'pb-0 last:pb-0' : 'pb-1 last:pb-0'}`}>
                <dt className="min-w-0 break-words text-[9px] leading-tight text-slate-600">{metric.label}</dt>
                <dd className={`shrink-0 font-black tabular-nums leading-none ${fullscreen ? 'text-sm' : 'text-[13px]'} ${metricTone[metric.tone || 'default']}`}>{metric.value}</dd>
              </div>
            ))}
          </dl>
        </aside>
      </div>
      <div className={`mt-auto grid grid-cols-[53px_minmax(0,1fr)] gap-1.5 rounded-lg bg-emerald-50/70 px-2 text-[10px] leading-tight ${fullscreen ? 'py-0.5' : 'py-1'}`}>
        <span className="font-bold text-emerald-700">Output</span>
        <span className="break-words font-semibold text-slate-800">{station.output}</span>
      </div>
    </article>
  );
};

const StationFlowRow: React.FC<{ stations: DemoStation[]; fullscreen: boolean; lastRow: boolean }> = ({ stations, fullscreen, lastRow }) => (
  <>
    <div className="grid min-w-0 grid-cols-1 items-stretch gap-2.5 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_26px_minmax(0,1fr)_26px_minmax(0,1fr)] xl:gap-2">
      {stations.map((station, index) => (
        <React.Fragment key={station.number}>
          <StationCard station={station} fullscreen={fullscreen} />
          {index < stations.length - 1 && <>
            <div aria-hidden="true" className="hidden items-center justify-center text-emerald-600 xl:flex">
              <svg viewBox="0 0 26 16" className="h-4 w-full overflow-visible"><path d="M1 8H21" fill="none" stroke="currentColor" strokeWidth="2" /><path d="m16 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </div>
            {!lastRow && <div aria-hidden="true" className="flex items-center justify-center text-emerald-600 md:hidden"><ArrowDown className="h-4 w-4 stroke-[3]" /></div>}
          </>}
        </React.Fragment>
      ))}
    </div>
    {!lastRow && <>
      <div aria-hidden="true" className="hidden h-5 xl:block">
        <svg viewBox="0 0 1000 20" preserveAspectRatio="none" className="h-full w-full overflow-visible">
          <defs><marker id={`flow-arrow-${stations[0].number}`} markerWidth="7" markerHeight="7" refX="5.5" refY="3.5" orient="auto"><path d="M0 0 7 3.5 0 7" fill="none" stroke="#16a34a" strokeWidth="1.5" /></marker></defs>
          <path d="M840 0V6H160V18" fill="none" stroke="#16a34a" strokeWidth="2" markerEnd={`url(#flow-arrow-${stations[0].number})`} />
        </svg>
      </div>
      <div aria-hidden="true" className="flex items-center justify-center text-emerald-600 md:hidden"><ArrowDown className="h-4 w-4 stroke-[3]" /></div>
      <div aria-hidden="true" className="hidden items-center justify-center text-emerald-600 md:flex xl:hidden"><ArrowDown className="h-4 w-4 stroke-[3]" /></div>
    </>}
  </>
);

const FloorMonitoringView: React.FC = () => {
  const { activeView } = useApp();
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenFallback, setFullscreenFallback] = useState(false);
  const pageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const updateFullscreen = () => {
      const active = document.fullscreenElement === pageRef.current;
      setIsFullscreen(active);
      if (!active) setFullscreenFallback(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && fullscreenFallback) setFullscreenFallback(false);
    };
    document.addEventListener('fullscreenchange', updateFullscreen);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', updateFullscreen);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [fullscreenFallback]);

  useEffect(() => {
    if (activeView === 'floor-monitoring') return;
    if (document.fullscreenElement === pageRef.current) void document.exitFullscreen();
    setFullscreenFallback(false);
  }, [activeView]);

  const toggleFullscreen = async () => {
    if (isFullscreen && document.fullscreenElement === pageRef.current) {
      await document.exitFullscreen();
      return;
    }
    if (fullscreenFallback) {
      setFullscreenFallback(false);
      return;
    }
    const page = pageRef.current;
    if (!page || typeof page.requestFullscreen !== 'function') {
      setFullscreenFallback(true);
      return;
    }
    try {
      await page.requestFullscreen();
    } catch {
      setFullscreenFallback(true);
    }
  };

  const rows = [0, 1, 2].map((row) => FLOOR_MONITORING_STATIONS.slice(row * 3, row * 3 + 3));

  return (
    <div ref={pageRef} className={`floor-monitoring-page production-screen min-h-0 flex-1 overflow-y-auto bg-slate-50 p-3 sm:p-4 xl:p-5 ${fullscreenFallback || isFullscreen ? 'fixed inset-0 z-[100] h-[100dvh] w-screen overflow-auto' : ''}`}>
      <div className={`mx-auto space-y-3.5 ${isFullscreen || fullscreenFallback ? 'max-w-[3000px] 2xl:space-y-3 2xl:p-2 min-[2500px]:space-y-5' : 'max-w-[1800px]'}`}>
        <header className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-sm"><Factory className="h-6 w-6" /></span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-black tracking-tight text-slate-950 sm:text-2xl">Production Floor Monitoring</h1>
                <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-1 text-[9px] font-black uppercase tracking-wider text-amber-800">Demo Data</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">Real-time status of all production stations, material flow, and quality checks.</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-emerald-700"><span className="h-2 w-2 rounded-full bg-emerald-500" />LIVE</span>
            <span className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-700">Shift: A</span>
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-700"><CalendarDays className="h-3.5 w-3.5" />Today</span>
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-emerald-700"><RefreshCw className="h-3.5 w-3.5" />Auto (30s)</span>
            <button type="button" onClick={() => void toggleFullscreen()} aria-label={isFullscreen || fullscreenFallback ? 'Exit fullscreen' : 'Enter fullscreen'} title={isFullscreen || fullscreenFallback ? 'Exit fullscreen' : 'Fullscreen'} className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-slate-600 hover:bg-slate-50">
              {isFullscreen || fullscreenFallback ? <Minimize className="h-4 w-4" /> : <Fullscreen className="h-4 w-4" />}
              {(isFullscreen || fullscreenFallback) && <span className="text-[10px] font-bold">Exit Fullscreen</span>}
            </button>
          </div>
        </header>

        <section aria-label="Demonstration production KPIs" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {FLOOR_MONITORING_KPIS.map((item) => {
            const Icon = kpiIcons[item.icon];
            return <article key={item.label} className="flex min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
              <Icon className="h-5 w-5 shrink-0 text-emerald-700" />
              <div className="min-w-0"><div className="truncate text-lg font-black leading-none text-slate-950">{item.value}</div><div className="mt-1 truncate text-[9px] font-semibold text-slate-600">{item.label}</div></div>
            </article>;
          })}
        </section>

        <section aria-label="Production stations" className={`space-y-2.5 ${isFullscreen || fullscreenFallback ? '2xl:space-y-1.5 min-[2500px]:space-y-4' : ''}`}>
          {rows.map((stations, index) => <StationFlowRow key={stations[0]?.number} stations={stations} fullscreen={isFullscreen || fullscreenFallback} lastRow={index === rows.length - 1} />)}
        </section>

        <section aria-label="Floor summary panels" className="grid gap-3 lg:grid-cols-3">
          <article className="flex h-full flex-col rounded-2xl border border-red-100 bg-white p-3 shadow-sm">
            <header className="mb-3 flex items-center gap-2 rounded-xl bg-red-50 px-3 py-2 text-red-900"><Wrench className="h-4 w-4 text-red-700" /><h2 className="text-sm font-black">Rework / Review</h2></header>
            <p className="mb-2 text-[10px] text-slate-500">Failed / hold items under investigation or repair.</p>
            <div className="mt-auto grid grid-cols-4 gap-1.5 text-center">
              {[['Modules', FLOOR_MONITORING_SUMMARIES.rework.modules], ['Packs', FLOOR_MONITORING_SUMMARIES.rework.packs], ['Racks', FLOOR_MONITORING_SUMMARIES.rework.racks], ['Total', FLOOR_MONITORING_SUMMARIES.rework.total]].map(([label, value]) => <div key={label} className="rounded-lg bg-red-50/70 p-2"><div className="text-[9px] text-slate-600">{label}</div><div className={`mt-0.5 text-lg font-black tabular-nums ${label === 'Total' ? 'text-red-700' : 'text-slate-900'}`}>{value}</div></div>)}
            </div>
          </article>

          <article className="flex h-full flex-col rounded-2xl border border-blue-100 bg-white p-3 shadow-sm">
            <header className="mb-3 flex items-center gap-2 rounded-xl bg-blue-50 px-3 py-2 text-blue-950"><Warehouse className="h-4 w-4 text-blue-700" /><h2 className="text-sm font-black">Warehouse Inventory</h2></header>
            <div className="grid grid-cols-[minmax(0,1fr)_64px_64px] gap-x-2 px-2 pb-1 text-[9px] font-bold text-slate-500"><span /> <span className="text-right">Packs</span><span className="text-right">Racks</span></div>
            {FLOOR_MONITORING_SUMMARIES.warehouse.map((row) => <div key={row.location} className="grid grid-cols-[minmax(0,1fr)_64px_64px] items-center gap-x-2 border-t border-slate-100 px-2 py-1.5 text-[11px]"><span className="font-semibold text-slate-700">{row.location}</span><span className="text-right text-sm font-bold tabular-nums text-slate-800">{row.packs}</span><span className="text-right text-sm font-bold tabular-nums text-slate-800">{row.racks}</span></div>)}
            <div className="mt-auto border-t border-blue-100 pt-1 text-right text-xs font-black text-blue-800">Total: {FLOOR_MONITORING_SUMMARIES.warehouseTotal}</div>
          </article>

          <article className="flex h-full flex-col rounded-2xl border border-emerald-100 bg-white p-3 shadow-sm">
            <header className="mb-3 flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-emerald-950"><Truck className="h-4 w-4 text-emerald-700" /><h2 className="text-sm font-black">Dispatch / Sale</h2></header>
            <div className="mt-auto grid grid-cols-3 gap-1.5">
              {FLOOR_MONITORING_SUMMARIES.dispatch.map((item) => <div key={item.label} className="rounded-lg border border-slate-100 p-2 text-center"><div className="text-[9px] text-slate-500">{item.label}</div><div className="mt-0.5 text-lg font-black tabular-nums text-slate-900">{item.value}</div></div>)}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2"><p className="text-[10px] text-slate-500">Released racks/cabinets dispatched to customers.</p><button type="button" title="Demo only — no dispatch action" className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[10px] font-bold text-emerald-800"><CheckCircle2 className="h-3 w-3" />View Dispatches<ArrowRight className="h-3 w-3" /></button></div>
          </article>
        </section>
        <p className="pb-1 text-center text-[9px] font-semibold text-slate-400"><HardHat className="mr-1 inline h-3 w-3" />Static demonstration screen. Values do not represent live MES production data.</p>
      </div>
    </div>
  );
};

export { FloorMonitoringView };
