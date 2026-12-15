/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { lazy, Suspense, useEffect, useState } from 'react';
import { Analytics } from '@vercel/analytics/react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AppProvider, NavView, useApp } from './context/AppContext';
import { Header } from './components/common/Header';
import { Sidebar } from './components/common/Sidebar';
import LoginPage from './components/auth/LoginPage';
import { CheckCircle2, AlertTriangle, Info, X } from 'lucide-react';
import { APP_CACHE_RETENTION_MS, cleanupDashboardStatsCache } from './lib/appCacheCleanup';
import { isAdministrator, isExecutiveOrInventoryManager } from './lib/roleChecks';

const DashboardView = lazy(() => import('./components/dashboard/DashboardView').then(module => ({ default: module.DashboardView })));
const CEOMonitoringView = lazy(() => import('./components/dashboard/CEOMonitoringView').then(module => ({ default: module.CEOMonitoringView })));
const FloorMonitoringView = lazy(() => import('./components/production/FloorMonitoringView').then(module => ({ default: module.FloorMonitoringView })));
const ProductionFlowView = lazy(() => import('./components/production/ProductionFlowView').then(module => ({ default: module.ProductionFlowView })));
const VisualBatteryBuilder = lazy(() => import('./components/production/VisualBatteryBuilder').then(module => ({ default: module.VisualBatteryBuilder })));
const CellWorkflowView = lazy(() => import('./components/production/CellWorkflowView').then(module => ({ default: module.CellWorkflowView })));
const ModuleWorkflowView = lazy(() => import('./components/production/ModuleWorkflowView').then(module => ({ default: module.ModuleWorkflowView })));
const BatteryPackWorkflowView = lazy(() => import('./components/production/BatteryPackWorkflowView').then(module => ({ default: module.BatteryPackWorkflowView })));
const RackAssemblyView = lazy(() => import('./components/production/RackAssemblyView').then(module => ({ default: module.RackAssemblyView })));
const ContainerFloorView = lazy(() => import('./components/production/ContainerFloorView').then(module => ({ default: module.ContainerFloorView })));
const ProductionPlanningView = lazy(() => import('./components/planning/ProductionPlanningView').then(module => ({ default: module.ProductionPlanningView })));
const SupplierImportView = lazy(() => import('./components/supplier/SupplierImportView').then(module => ({ default: module.SupplierImportView })));
const InventoryView = lazy(() => import('./components/inventory/InventoryView').then(module => ({ default: module.InventoryView })));
const IssuedView = lazy(() => import('./components/issued/IssuedView').then(module => ({ default: module.IssuedView })));
const TraceabilityView = lazy(() => import('./components/traceability/TraceabilityView').then(module => ({ default: module.TraceabilityView })));
const IssuesErrorsView = lazy(() => import('./components/issues/IssuesErrorsView').then(module => ({ default: module.IssuesErrorsView })));
const QuarantineView = lazy(() => import('./components/quarantine/QuarantineView').then(module => ({ default: module.QuarantineView })));
const ProductConfiguratorView = lazy(() => import('./components/products/ProductConfiguratorView').then(module => ({ default: module.ProductConfiguratorView })));
const RackShellConfiguratorView = lazy(() => import('./components/products/RackShellConfiguratorView').then(module => ({ default: module.RackShellConfiguratorView })));
const AuditTrailView = lazy(() => import('./components/audit/AuditTrailView').then(module => ({ default: module.AuditTrailView })));
const SecurityView = lazy(() => import('./components/security/SecurityView').then(module => ({ default: module.SecurityView })));
const RecycleBinView = lazy(() => import('./components/admin/RecycleBinView').then(module => ({ default: module.RecycleBinView })));
const WarehouseView = lazy(() => import('./components/warehouse/WarehouseView').then(module => ({ default: module.WarehouseView })));
const SoldView = lazy(() => import('./components/sold/SoldView').then(module => ({ default: module.SoldView })));

const AppContent: React.FC = () => {
  const { activeView, setActiveView, sidebarOpen, setSidebarOpen, notifications, dismissNotification, addNotification } = useApp();
  const { isAuthenticated, authLoading, currentUser, hasPermission } = useAuth();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const cleanup = () => {
      try {
        cleanupDashboardStatsCache(window.localStorage);
      } catch {
        // Ignore unavailable browser storage.
      }
    };
    cleanup();
    const timer = window.setInterval(cleanup, APP_CACHE_RETENTION_MS);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const handleServiceWorkerError = () => {
      addNotification(
        'warning',
        'Offline support unavailable',
        'MES still works online, but the app may not open without a network connection.'
      );
    };
    window.addEventListener('p2g-service-worker-error', handleServiceWorkerError);
    return () => window.removeEventListener('p2g-service-worker-error', handleServiceWorkerError);
  }, [addNotification]);
  const openSidebar = () => {
    setSidebarOpen(true);
    setMobileNavOpen(true);
  };
  const closeSidebar = () => {
    setSidebarOpen(false);
    setMobileNavOpen(false);
  };
  const canManageUsers = hasPermission('security.view') || isAdministrator(currentUser);
  const isCeo = isExecutiveOrInventoryManager(currentUser);
  const effectiveView: NavView = activeView;

  // If auth is still loading (initial check in progress), show studio loader
  if (authLoading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-50 p-6">
        <div className="animate-card-enter rounded-2xl border border-slate-200 bg-white px-10 py-8 text-center shadow-lg">
          <div className="mx-auto mb-4 h-10 w-10 rounded-xl border-2 border-emerald-200 border-t-emerald-600 animate-spin" />
          <h1 className="text-xl font-black tracking-tight text-slate-900">Power2Go MES</h1>
          <p className="mt-1.5 text-xs font-medium text-slate-500">Initializing workstation session...</p>
        </div>
      </div>
    );
  }

  // If NOT authenticated — show LOGIN page (the auth gate)
  if (!isAuthenticated) {
    return <LoginPage />;
  }

  // Authenticated — render the MES application
  const renderView = (view: NavView) => {
    switch (view) {
      case 'dashboard':
        return hasPermission('dashboard.view') ? <DashboardView /> : <CEOMonitoringView />;
      case 'ceo-monitoring':
        return <CEOMonitoringView />;
      case 'floor-monitoring':
        return hasPermission('production_flow.view') ? <FloorMonitoringView /> : <CEOMonitoringView />;
      case 'production-flow':
        return <ProductionFlowView />;
      case 'container-floor':
        return <ContainerFloorView />;
      case 'production':
        return <VisualBatteryBuilder />;
      case 'workflow-cell':
        return <CellWorkflowView />;
      case 'workflow-module':
        return <ModuleWorkflowView />;
      case 'workflow-pack':
        return <BatteryPackWorkflowView />;
      case 'rack-assembly':
        return <RackAssemblyView />;
      case 'planning':
        return <ProductionPlanningView />;
      case 'supplier':
        return <SupplierImportView />;
      case 'inventory':
        return <InventoryView />;
      case 'issued':
        return (hasPermission('inventory_batteries.view') || hasPermission('inventory_racks.view') || hasPermission('warehouse.view') || isCeo) ? <IssuedView /> : <CEOMonitoringView />;
      case 'traceability':
        return <TraceabilityView />;
      case 'issues':
        return (hasPermission('traceability.view') || hasPermission('supplier_import.view') || hasPermission('scrap.view') || isCeo)
          ? <IssuesErrorsView />
          : <CEOMonitoringView />;
      case 'quarantine':
        return <QuarantineView />;
      case 'scrap':
        return <QuarantineView />;
      case 'products':
        return <ProductConfiguratorView />;
      case 'rack-shells':
        return <RackShellConfiguratorView />;
      case 'audit':
        return <AuditTrailView />;
      case 'security':
        return canManageUsers ? <SecurityView /> : <CEOMonitoringView />;
      case 'recycle-bin':
        return canManageUsers ? <RecycleBinView /> : <CEOMonitoringView />;
      case 'warehouse':
        return <WarehouseView />;
      case 'sold':
        return <SoldView />;
      default:
        return <CEOMonitoringView />;
    }
  };

  return (
    <div className="app-shell flex flex-col h-screen w-screen overflow-hidden bg-slate-50 font-sans text-slate-900 antialiased">
      <div className="flex flex-1 overflow-hidden">
        {sidebarOpen && <Sidebar isOpen={sidebarOpen} onClose={closeSidebar} />}
        {mobileNavOpen && sidebarOpen && (
          <button
            type="button"
            aria-label="Close navigation"
            className="mobile-nav-backdrop fixed inset-0 z-40 bg-black/30 md:hidden"
            onClick={closeSidebar}
          />
        )}
        <main className="app-main flex-1 flex flex-col overflow-y-auto overflow-x-hidden relative bg-slate-50">
          <Header onOpenNavigation={openSidebar} onToggleSidebar={() => setSidebarOpen(open => !open)} isSidebarOpen={sidebarOpen} />
          <Suspense
            fallback={
              <div className="grid flex-1 place-items-center bg-slate-50 p-8 animate-fade-in">
                <div className="flex flex-col items-center gap-3">
                  <div className="h-8 w-8 rounded-full border-2 border-emerald-200 border-t-emerald-600 animate-spin" />
                  <span className="text-[11px] font-black uppercase tracking-[0.18em] text-slate-500">
                    Loading workspace
                  </span>
                </div>
              </div>
            }
          >
            <div className={`flex-1 flex flex-col min-h-0 ${effectiveView === 'floor-monitoring' ? '' : 'animate-page-enter'}`}>
              {renderView(effectiveView)}
            </div>
          </Suspense>
        </main>
      </div>

      {/* Toast Notifications Overlay */}
      {notifications.length > 0 && (
        <div className="fixed bottom-12 right-4 z-50 space-y-2 max-w-sm w-full pointer-events-none">
          {notifications.map(n => (
            <div
              key={n.id}
              className={`p-4 rounded-xl shadow-lg border pointer-events-auto flex items-start space-x-3 text-xs transition-all animate-slide-up ${
                n.type === 'success'
                  ? 'bg-slate-900 text-white border-emerald-500/50'
                  : n.type === 'error'
                  ? 'bg-red-950 text-white border-black'
                  : n.type === 'warning'
                  ? 'bg-slate-950 text-white border-slate-700'
                  : 'bg-slate-900 text-white border-slate-700'
              }`}
            >
              <div className="shrink-0 mt-0.5">
                {n.type === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                {n.type === 'error' && <AlertTriangle className="w-4 h-4 text-slate-500" />}
                {n.type === 'warning' && <AlertTriangle className="w-4 h-4 text-slate-400" />}
                {n.type === 'info' && <Info className="w-4 h-4 text-emerald-400" />}
              </div>
              <div className="flex-1">
                <p className="font-bold">{n.title}</p>
                <p className="text-[11px] text-slate-300 mt-0.5">{n.message}</p>
              </div>
              <button
                onClick={() => dismissNotification(n.id)}
                className="text-slate-400 hover:text-white p-0.5 rounded"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      <Analytics />
    </div>
  );
};

const NetworkStatusBanner: React.FC = () => {
  const [isOnline, setIsOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);

  useEffect(() => {
    const updateNetworkStatus = () => setIsOnline(navigator.onLine);
    updateNetworkStatus();
    window.addEventListener('online', updateNetworkStatus);
    window.addEventListener('offline', updateNetworkStatus);
    return () => {
      window.removeEventListener('online', updateNetworkStatus);
      window.removeEventListener('offline', updateNetworkStatus);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div
      className="fixed left-1/2 top-3 z-[60] w-[calc(100%-1.5rem)] max-w-lg -translate-x-1/2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-center text-xs font-semibold text-amber-900 shadow-lg"
      style={{ top: 'max(0.75rem, env(safe-area-inset-top))' }}
      role="status"
      aria-live="polite"
    >
      You are offline. MES production data and changes require an internet connection.
    </div>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <AppProvider>
        <NetworkStatusBanner />
        <AppContent />
      </AppProvider>
    </AuthProvider>
  );
}
