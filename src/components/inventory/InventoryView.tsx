import React, { useState, useEffect, useRef } from 'react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { api, preferredLifecycleStatus } from '../../services/api';
import { batterySerialCapacityToken, normalizeBatterySerial } from '../../lib/batteryNaming';
import { normalizeRackSerial } from '../../lib/rackNaming';
import { getCellInventoryStatus } from '../../lib/cellInventoryStatus';
import { getControllerInventoryBucket, getInventoryStatusPageIds } from '../../lib/inventoryStatus';
import { CellItem, BMSItem, BMUItem, ModuleItem, BatteryUnit, IssueEntityType, IssuanceDetails } from '../../types';
import { downloadBatteryReport, downloadCellReport, downloadRackReport } from '../../lib/cellReportExport';
import { getIssuedDisplayStatus, isItemIssued } from '../../lib/issuance';
import { IssueModal } from '../common/IssueModal';
import { QRCodeModal } from '../common/QRCodeModal';
import { ScannerModal } from '../common/ScannerModal';
import { BatteryReportModal } from '../common/BatteryReportModal';
import { RackInspectionModal } from '../common/RackInspectionModal';
import { RackFatReportModal } from '../common/RackFatReportModal';
import { CopyToClipboardButton } from '../common/CopyToClipboardButton';
import { RetryState } from '../common/RetryState';
import {
  Boxes,
  Layers,
  Cpu,
  Search,
  Filter,
  QrCode,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ChevronRight,
  Eye,
  Plus,
  Pencil,
  Trash2,
  Download,
  UserCheck,
  FileCheck,
  FileText,
} from 'lucide-react';

type Tab = 'CELLS' | 'BMS' | 'BMU' | 'MODULES' | 'BATTERIES' | 'RACKS';
type CellStatusRowsCache = {
  pages: Map<number, CellItem[]>;
  allRows?: CellItem[];
  warehouseStatuses?: Record<string, string>;
};
const INVENTORY_PAGE_SIZE = 25;

const cellStatuses = [
  'IN_STOCK', 'FLOOR_STOCK', 'IN_MODULE', 'IN_PACK', 'IN_RACK', 'KARACHI_WAREHOUSE', 'LAHORE_WAREHOUSE', 'SOLD', 'DAMAGE', 'REUSABLE', 'ISSUED',
] as const;

const displayRackSerial = normalizeRackSerial;
const displayBatterySerial = normalizeBatterySerial;
const displayRackTemplate = (value: unknown, rack?: any) => {
  const serial = String(rack?.serialNumber || rack?.serial_number || '');
  const serialCapMatch = serial.match(/(?:RACK|CAB)-(\d+(?:\.\d+)?)KWH/i);
  if (rack?.actualCapacityKwh && Number(rack.actualCapacityKwh) > 0) {
    if (!serialCapMatch || Math.abs(Number(rack.actualCapacityKwh) - parseFloat(serialCapMatch[1])) < 0.1) {
      return `${rack.actualCapacityKwh} kWh`;
    }
  }
  if (serialCapMatch) return `${serialCapMatch[1]} kWh`;
  if (rack?.actual_capacity_kwh && Number(rack.actual_capacity_kwh) > 0) return `${rack.actual_capacity_kwh} kWh`;
  const str = String(value || '').toUpperCase();
  if (str === 'RACK_70KWH' || str === 'CABINET_70KWH') return '67.5 kWh';
  const match = str.match(/(?:RACK|CABINET)_(\d+(?:\.\d+)?)KWH/);
  if (match) return `${match[1]} kWh`;
  return str || '-';
};

async function fetchAllInventoryPages<T>(fetchPage: (limit: number, offset: number) => Promise<T[]>): Promise<T[]> {
  const pageSize = 250;
  const rows: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const page = await fetchPage(pageSize, offset);
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

export const InventoryView: React.FC = () => {
  const { setActiveView, setActiveModuleId, setActiveBatteryId, setBatteryBuilderEditRequested, setRackAssemblyEditId, setQuickSearchQuery, refreshKey, addNotification, triggerRefresh, inventoryTab, setInventoryTab, confirmAction, promptAction } = useApp();
  const { hasPermission } = useAuth();
  const canManageInventory = hasPermission('MANAGE_INVENTORY');
  const requireInventoryMutation = (message: string) => {
    if (canManageInventory) return true;
    addNotification('error', 'Permission denied', message);
    return false;
  };
  const activeTab = inventoryTab;
  const setActiveTab = setInventoryTab;
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [cells, setCells] = useState<CellItem[]>([]);
  const [warehouseCellStatuses, setWarehouseCellStatuses] = useState<Record<string, string>>({});
  const [warehouseEntityStatuses, setWarehouseEntityStatuses] = useState<Record<string, string>>({});
  const [allCellsCount, setAllCellsCount] = useState<number | null>(null);
  const [cellCountsError, setCellCountsError] = useState(false);
  const [cellCountsLoading, setCellCountsLoading] = useState(false);
  const cellCountsRequestIdRef = useRef(0);
  const inventoryRequestIdRef = useRef(0);
  const cellCountsRefreshKeyRef = useRef(refreshKey);
  const [dashboardStats, setDashboardStats] = useState<any>(null);
  const [inventoryPage, setInventoryPage] = useState(0);
  const [hasMoreInventory, setHasMoreInventory] = useState(false);
  const [bmsUnits, setBmsUnits] = useState<BMSItem[]>([]);
  const [bmuUnits, setBmuUnits] = useState<BMUItem[]>([]);
  const [modules, setModules] = useState<ModuleItem[]>([]);
  const [batteries, setBatteries] = useState<BatteryUnit[]>([]);
  const [racks, setRacks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [exportingCells, setExportingCells] = useState(false);
  const [exportingBatteryReport, setExportingBatteryReport] = useState(false);
  const [exportingRackReport, setExportingRackReport] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Record<Tab, string[]>>({
    CELLS: [],
    BMS: [],
    BMU: [],
    MODULES: [],
    BATTERIES: [],
    RACKS: [],
  });

  // BMS Ingestion Modal
  const [showBmsModal, setShowBmsModal] = useState(false);
  const [bmsCount, setBmsCount] = useState(10);
  const [bmsModel, setBmsModel] = useState('PACE-51.2V-100A-CAN');
  const [bmsManufacturer, setBmsManufacturer] = useState('');
  const [bmsBatchNumber, setBmsBatchNumber] = useState('');
  const [bmsSerials, setBmsSerials] = useState('');
  const [ingestingBms, setIngestingBms] = useState(false);
  const [showBmuModal, setShowBmuModal] = useState(false);
  const [bmuCount, setBmuCount] = useState(10);
  const [bmuModel, setBmuModel] = useState('Power2Go BMU-X1');
  const [bmuManufacturer, setBmuManufacturer] = useState('Power2Go');
  const [bmuBatchNumber, setBmuBatchNumber] = useState('');
  const [bmuSerials, setBmuSerials] = useState('');
  const [serialScanner, setSerialScanner] = useState<'BMS' | 'BMU' | null>(null);
  const [ingestingBmu, setIngestingBmu] = useState(false);

  // Detail Modal & QR Modal
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrData, setQrData] = useState<any | null>(null);
  const [reportBattery, setReportBattery] = useState<BatteryUnit | null>(null);
  const [fatReportRack, setFatReportRack] = useState<any | null>(null);
  const [inspectionRack, setInspectionRack] = useState<any | null>(null);
  const [rackEditTarget, setRackEditTarget] = useState<any | null>(null);
  const [rackEditSuffix, setRackEditSuffix] = useState('');
  const [rackEditSaving, setRackEditSaving] = useState(false);
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [issueTarget, setIssueTarget] = useState<{
    entityType: IssueEntityType;
    entityId: string;
    serialNumber: string;
    barcode?: string | null;
    currentIssuance?: IssuanceDetails;
  } | null>(null);

  const openIssueModal = (
    entityType: IssueEntityType,
    entityId: string,
    serialNumber: string,
    item: {
      issuedToPerson?: string;
      issuedToDepartment?: string;
      issuedBy?: string;
      issuedAt?: string;
    },
    barcode?: string | null
  ) => {
    setIssueTarget({
      entityType,
      entityId,
      serialNumber,
      barcode: barcode || null,
      currentIssuance: {
        issuedToPerson: item.issuedToPerson,
        issuedToDepartment: item.issuedToDepartment,
        issuedBy: item.issuedBy,
        issuedAt: item.issuedAt,
      },
    });
    setIssueModalOpen(true);
  };

  const saveRackEdit = async () => {
    if (!requireInventoryMutation('You do not have permission to edit rack serials.')) return;
    if (!rackEditTarget || !/^\d{4}$/.test(rackEditSuffix)) {
      addNotification('error', 'Invalid Serial', 'Rack serial suffix must contain exactly 4 digits.');
      return;
    }
    if (String(rackEditTarget.serialNumber || '').match(/-(\d{4})$/)?.[1] === rackEditSuffix) {
      setRackEditTarget(null);
      return;
    }
    setRackEditSaving(true);
    try {
      await api.updateRackSerial(rackEditTarget.id, rackEditSuffix);
      addNotification('success', 'Rack Updated', 'Rack serial was updated successfully.');
      setRackEditTarget(null);
      triggerRefresh();
    } catch (error: any) {
      addNotification('error', 'Rack Update Failed', error.message || 'Could not update this rack.');
    } finally {
      setRackEditSaving(false);
    }
  };

  const cellStatusRowsCacheRef = useRef(new Map<string, CellStatusRowsCache>());
  const statusIdIndexForCurrentFilter = statusFilter && !search ? dashboardStats?.inventoryIdsByStatus : undefined;

  const getCachedStatusIds = (tab: Tab, status: string) => {
    const ids = dashboardStats?.inventoryIdsByStatus?.[tab]?.[status];
    return Array.isArray(ids) ? ids as string[] : undefined;
  };

  useEffect(() => {
    setInventoryPage(0);
    setHasMoreInventory(false);
    const timer = window.setTimeout(() => {
      void loadInventory(0);
    }, search ? 350 : 0);
    return () => window.clearTimeout(timer);
  }, [activeTab, search, statusFilter, refreshKey, statusIdIndexForCurrentFilter]);

  useEffect(() => {
    let isCurrent = true;
    // Reuse the shared short-lived dashboard cache; refreshKey already changes after MES mutations.
    void api.getDashboardStats()
      .then(stats => { if (isCurrent) setDashboardStats(stats); })
      .catch(err => console.error('Failed to load dashboard stats', err));
    return () => { isCurrent = false; };
  }, [refreshKey]);

  useEffect(() => {
    cellStatusRowsCacheRef.current.clear();
  }, [refreshKey]);

  const loadCellCounts = async (forceRefresh = false) => {
    const requestId = ++cellCountsRequestIdRef.current;
    setCellCountsLoading(true);
    setCellCountsError(false);
    try {
      const counts = await api.getCellCounts(forceRefresh);
      if (requestId === cellCountsRequestIdRef.current) setAllCellsCount(counts.total);
    } catch (error: any) {
      if (requestId === cellCountsRequestIdRef.current) setCellCountsError(true);
      console.error('Failed to load cell counts', {
        code: error?.code,
        status: error?.status,
        message: error?.message || 'Cell count request failed',
      });
    } finally {
      if (requestId === cellCountsRequestIdRef.current) setCellCountsLoading(false);
    }
  };

  const loadInventory = async (page = 0) => {
    const requestId = ++inventoryRequestIdRef.current;
    const isCurrentRequest = () => requestId === inventoryRequestIdRef.current;
    const append = page > 0;
    const pageSize = INVENTORY_PAGE_SIZE;
    const cachedStatusIds = statusFilter && !search ? getCachedStatusIds(activeTab, statusFilter) : undefined;
    const hasCachedStatusIds = cachedStatusIds !== undefined;
    const statusPageIds = hasCachedStatusIds
      ? getInventoryStatusPageIds(cachedStatusIds, page, pageSize)
      : [];
    const cellStatusCacheKey = statusFilter
      ? JSON.stringify([statusFilter, search.trim().toLowerCase(), refreshKey])
      : '';
    let moreAvailable = false;
    setLoading(true);
    try {
      if (activeTab === 'CELLS') {
        const cachedStatusRows = statusFilter && !search ? cellStatusRowsCacheRef.current.get(cellStatusCacheKey) : undefined;
        if (cachedStatusRows?.allRows || cachedStatusRows?.pages.has(page)) {
          const cachedRows = cachedStatusRows.allRows || Array.from(cachedStatusRows.pages.entries())
            .sort(([left], [right]) => left - right)
            .flatMap(([, rows]) => rows);
          if (cachedStatusRows.warehouseStatuses) setWarehouseCellStatuses(cachedStatusRows.warehouseStatuses);
          setCells(cachedRows);
          setInventoryPage(page);
          moreAvailable = hasCachedStatusIds
            ? (page + 1) * pageSize < cachedStatusIds.length
            : cachedRows.length > (page + 1) * pageSize;
          setHasMoreInventory(moreAvailable);
          return moreAvailable;
        }
        const cellsPromise = api.getCells({
          ids: hasCachedStatusIds ? statusPageIds : undefined,
          search: search || undefined,
          includeBatterySerial: true,
          limit: statusFilter && !hasCachedStatusIds ? 500 : pageSize,
          offset: statusFilter && !hasCachedStatusIds ? page * pageSize : hasCachedStatusIds ? 0 : page * pageSize,
          fields: 'id,internal_serial,supplier_barcode,qr_code,supplier_ocv_v,supplier_ir_mohm,production_ocv_v,production_ir_mohm,grade,status,lifecycle_status,reserved_for_order_id,reserved_for_battery_id,tested_at,created_at,updated_at,supplier:suppliers(name),issued_to_person,issued_to_department,issued_by,issued_at',
        });
        if (page === 0) {
          const forceCountRefresh = cellCountsRefreshKeyRef.current !== refreshKey;
          cellCountsRefreshKeyRef.current = refreshKey;
          void loadCellCounts(forceCountRefresh);
        }
        const warehouseStatusesPromise = statusFilter && page === 0 ? api.getWarehouseCellStatuses() : Promise.resolve(warehouseCellStatuses);
        const [res, warehouseStatuses] = await Promise.all([cellsPromise, warehouseStatusesPromise]);
        if (!isCurrentRequest()) return false;
        if (statusFilter && !search) {
          const cache = cachedStatusRows || { pages: new Map<number, CellItem[]>() };
          if (hasCachedStatusIds) cache.pages.set(page, res);
          else cache.allRows = res;
          if (page === 0) cache.warehouseStatuses = warehouseStatuses;
          cellStatusRowsCacheRef.current.set(cellStatusCacheKey, cache);
          const cachedRows = cache.allRows || Array.from(cache.pages.entries())
            .sort(([left], [right]) => left - right)
            .flatMap(([, rows]) => rows);
          setCells(cachedRows);
        } else {
          setCells(previous => append ? [...previous, ...res] : res);
        }
        moreAvailable = hasCachedStatusIds
          ? (page + 1) * pageSize < cachedStatusIds.length
          : !statusFilter && res.length === pageSize;
        setHasMoreInventory(moreAvailable);
        setInventoryPage(page);
        if (statusFilter) setWarehouseCellStatuses(warehouseStatuses);
      } else if (activeTab === 'BMS') {
        const res = hasCachedStatusIds
          ? statusPageIds.length > 0 ? await api.getBmsUnits({ ids: statusPageIds }) : []
          : statusFilter
            ? await fetchAllInventoryPages((limit, offset) => api.getBmsUnits({ limit, offset, search }))
          : await api.getBmsUnits({ limit: pageSize, offset: page * pageSize, search });
        if (!isCurrentRequest()) return false;
        setBmsUnits(previous => append ? [...previous, ...res] : res);
        moreAvailable = hasCachedStatusIds ? (page + 1) * pageSize < cachedStatusIds.length : !statusFilter && res.length === pageSize;
        setHasMoreInventory(moreAvailable);
        setInventoryPage(page);
      } else if (activeTab === 'BMU') {
        const res = hasCachedStatusIds
          ? statusPageIds.length > 0 ? await api.getBmuUnits({ ids: statusPageIds }) : []
          : statusFilter
            ? await fetchAllInventoryPages((limit, offset) => api.getBmuUnits({ limit, offset, search }))
          : await api.getBmuUnits({ limit: pageSize, offset: page * pageSize, search });
        if (!isCurrentRequest()) return false;
        setBmuUnits(previous => append ? [...previous, ...res] : res);
        moreAvailable = hasCachedStatusIds ? (page + 1) * pageSize < cachedStatusIds.length : !statusFilter && res.length === pageSize;
        setHasMoreInventory(moreAvailable);
        setInventoryPage(page);
      } else if (activeTab === 'MODULES') {
        const res = hasCachedStatusIds
          ? statusPageIds.length > 0 ? await api.getModules({ ids: statusPageIds, includeCells: false }) : []
          : statusFilter
            ? await fetchAllInventoryPages((limit, offset) => api.getModules({ limit, offset, search, includeCells: false }))
          : await api.getModules({ limit: pageSize, offset: page * pageSize, search, includeCells: false });
        if (!isCurrentRequest()) return false;
        setModules(previous => append ? [...previous, ...res] : res);
        moreAvailable = hasCachedStatusIds ? (page + 1) * pageSize < cachedStatusIds.length : !statusFilter && res.length === pageSize;
        setHasMoreInventory(moreAvailable);
        setInventoryPage(page);
      } else if (activeTab === 'BATTERIES') {
        const [res, rackRows, warehouseStatuses] = await Promise.all([
          statusFilter
            ? hasCachedStatusIds
              ? statusPageIds.length > 0 ? api.getBatteries({ ids: statusPageIds, limit: pageSize, includeCells: false }) : Promise.resolve([])
              : fetchAllInventoryPages((limit, offset) => api.getBatteries({ limit, offset, search, includeCells: false }))
            : api.getBatteries({ limit: pageSize, offset: page * pageSize, search, includeCells: false }),
          api.getRacks({ summaryOnly: true }),
          page === 0 ? api.getWarehouseEntityStatuses() : Promise.resolve(warehouseEntityStatuses),
        ]);
        if (!isCurrentRequest()) return false;
        setBatteries(previous => append ? [...previous, ...res] : res);
        setRacks(rackRows);
        setWarehouseEntityStatuses(warehouseStatuses);
        moreAvailable = hasCachedStatusIds ? (page + 1) * pageSize < cachedStatusIds.length : !statusFilter && res.length === pageSize;
        setHasMoreInventory(moreAvailable);
        setInventoryPage(page);
      } else if (activeTab === 'RACKS') {
        const [res, warehouseStatuses] = await Promise.all([
          statusFilter
            ? hasCachedStatusIds
              ? statusPageIds.length > 0 ? api.getRacks({ ids: statusPageIds, limit: pageSize, summaryOnly: true }) : Promise.resolve([])
              : fetchAllInventoryPages((limit, offset) => api.getRacks({ limit, offset, search, summaryOnly: true }))
            : api.getRacks({ limit: pageSize, offset: page * pageSize, search, summaryOnly: true }),
          page === 0 ? api.getWarehouseEntityStatuses() : Promise.resolve(warehouseEntityStatuses),
        ]);
        if (!isCurrentRequest()) return false;
        setRacks(previous => append ? [...previous, ...res] : res);
        setWarehouseEntityStatuses(warehouseStatuses);
        moreAvailable = hasCachedStatusIds ? (page + 1) * pageSize < cachedStatusIds.length : !statusFilter && res.length === pageSize;
        setHasMoreInventory(moreAvailable);
        setInventoryPage(page);
      }
      return moreAvailable;
    } catch (err) {
      if (!isCurrentRequest()) return false;
      console.error('Failed to load inventory', err);
      addNotification('error', 'Inventory Load Failed', err instanceof Error ? err.message : 'Could not load inventory data.');
      return false;
    } finally {
      if (isCurrentRequest()) setLoading(false);
    }
  };

  const loadMoreInventory = () => {
    if (statusFilter) {
      const cachedStatusIds = !search ? getCachedStatusIds(activeTab, statusFilter) : undefined;
      if (cachedStatusIds !== undefined) {
        if (!loading && (inventoryPage + 1) * INVENTORY_PAGE_SIZE < cachedStatusIds.length) {
          void loadInventory(inventoryPage + 1);
        }
        return;
      }
      const total = getTabItems(activeTab).length;
      if (!loading && (inventoryPage + 1) * INVENTORY_PAGE_SIZE < total) {
        setInventoryPage(current => current + 1);
      }
      return;
    }
    if (loading || !hasMoreInventory) return;
    void loadInventory(inventoryPage + 1);
  };

  const loadAllInventory = async () => {
    if (statusFilter) {
      const cachedStatusIds = !search ? getCachedStatusIds(activeTab, statusFilter) : undefined;
      if (cachedStatusIds !== undefined) {
        if (loading) return;
        const pageCount = Math.ceil(cachedStatusIds.length / INVENTORY_PAGE_SIZE);
        for (let page = inventoryPage + 1; page < pageCount; page += 1) {
          await loadInventory(page);
        }
        return;
      }
      setInventoryPage(Math.max(0, Math.ceil(getTabItems(activeTab).length / INVENTORY_PAGE_SIZE) - 1));
      return;
    }
    if (loading || !hasMoreInventory) return;
    let nextPage = inventoryPage + 1;
    let moreAvailable = true;
    while (moreAvailable) {
      moreAvailable = await loadInventory(nextPage);
      nextPage += 1;
    }
  };

  const normalizeSerialList = (input: string): string[] => {
    const seen = new Set<string>();
    return input
      .split(/[\n,;]+/)
      .map(value => value.trim())
      .filter(Boolean)
      .filter(value => {
        const key = value.toUpperCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  };

  const exportCellReport = async () => {
    setExportingCells(true);
    try {
      const [exportCells, counts, warehouseStatuses, reusableCellIdList] = await Promise.all([
        api.getCells({ fields: '*' }),
        api.getCellCounts(),
        api.getWarehouseCellStatuses(),
        api.getReusableCellIds(),
      ]);
      if (exportCells.length === 0) throw new Error('No cell records are available to export.');
      downloadCellReport(exportCells, {
        rows: [],
        total: counts.total,
      }, { warehouseStatuses, reusableCellIds: new Set(reusableCellIdList) });
      addNotification('success', 'Cell report exported', `${exportCells.length.toLocaleString()} cell records were exported.`);
    } catch (error: any) {
      addNotification('error', 'Cell export failed', error?.message || error?.details || String(error) || 'Unable to export the cell inventory report.');
    } finally {
      setExportingCells(false);
    }
  };

  const editCellBatterySerial = async (cell: CellItem) => {
    if (!requireInventoryMutation('You do not have permission to edit battery serials.')) return;
    const batteryId = cell.reservedForBatteryId;
    const currentSerial = cell.assignedBatterySerial;
    if (!batteryId || !currentSerial) return;

    const capacityToken = batterySerialCapacityToken(currentSerial);
    const nextSerial = await promptAction(`Battery serial number (must contain ${capacityToken})`, 'Enter the new battery serial number.', currentSerial, 'Save');
    if (nextSerial === null) return;

    const normalizedSerial = nextSerial.trim().toUpperCase();
    if (!normalizedSerial) {
      addNotification('error', 'Serial update failed', 'Battery serial number cannot be empty.');
      return;
    }
    if (!normalizedSerial.includes(capacityToken)) {
      addNotification('error', 'Serial update failed', `Battery serial must include ${capacityToken}.`);
      return;
    }
    if (normalizedSerial === currentSerial) return;

    try {
      await api.updateBattery(batteryId, { serialNumber: normalizedSerial });
      addNotification('success', 'Battery Serial Updated', `Battery serial changed to ${normalizedSerial}.`);
      triggerRefresh();
    } catch (error: any) {
      addNotification('error', 'Serial Update Failed', error.message || 'Could not update battery serial.');
    }
  };

  const exportBatteryReport = async () => {
    setExportingBatteryReport(true);
    try {
      const exportBatteries = await api.getBatteries();
      downloadBatteryReport(exportBatteries);
      addNotification('success', 'Battery report exported', `${exportBatteries.length.toLocaleString()} battery records were exported.`);
    } catch (error: any) {
      addNotification('error', 'Battery export failed', error?.message || 'Unable to export the battery report.');
    } finally {
      setExportingBatteryReport(false);
    }
  };

  const exportRackReport = async () => {
    setExportingRackReport(true);
    try {
      const exportRacks = await api.getRacks();
      downloadRackReport(exportRacks);
      addNotification('success', 'Rack report exported', `${exportRacks.length.toLocaleString()} rack records were exported.`);
    } catch (error: any) {
      addNotification('error', 'Rack export failed', error?.message || 'Unable to export the rack report.');
    } finally {
      setExportingRackReport(false);
    }
  };

  const handleIngestBmu = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireInventoryMutation('You do not have permission to receive BMU inventory.')) return;
    setIngestingBmu(true);
    try {
      const serialNumbers = normalizeSerialList(bmuSerials);
      if (serialNumbers.length === 0) {
        throw new Error('Enter at least one BMU serial or leave the field empty to auto-generate values.');
      }
      const finalCount = serialNumbers.length;
      setBmuCount(finalCount);
      const res = await api.createBmuBatch({ count: finalCount, model: bmuModel, manufacturer: bmuManufacturer, batchNumber: bmuBatchNumber, serialNumbers });
      addNotification('success', 'BMU Batch Received', `Successfully ingested ${res.count} ${bmuModel} controllers`);
      setShowBmuModal(false);
      triggerRefresh();
      loadInventory();
    } catch (err: any) {
      addNotification('error', 'Ingestion Failed', err.message);
    } finally {
      setIngestingBmu(false);
    }
  };

  const handleIngestBms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireInventoryMutation('You do not have permission to receive BMS inventory.')) return;
    setIngestingBms(true);
    try {
      const serialNumbers = normalizeSerialList(bmsSerials);
      if (serialNumbers.length === 0) {
        throw new Error('Enter at least one BMS serial or leave the field empty to auto-generate values.');
      }
      const finalCount = serialNumbers.length;
      setBmsCount(finalCount);
      const res = await api.createBmsBatch({ count: finalCount, model: bmsModel, supplier: bmsManufacturer || 'Unknown Supplier', manufacturer: bmsManufacturer, batchNumber: bmsBatchNumber, serialNumbers });
      addNotification('success', 'BMS Batch Received', `Successfully ingested ${res.count} ${bmsModel} controllers`);
      setShowBmsModal(false);
      triggerRefresh();
      loadInventory();
    } catch (err: any) {
      addNotification('error', 'Ingestion Failed', err.message);
    } finally {
      setIngestingBms(false);
    }
  };

  const getStatusBadge = (status: string) => {
    const normalized = String(status || '').toUpperCase();
    if (normalized.startsWith('ISSUED')) {
      return 'bg-emerald-50 text-emerald-800 border-emerald-200 font-bold';
    }
    switch (normalized) {
      case 'AVAILABLE':
      case 'IN_STOCK':
      case 'FLOOR_STOCK':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'RESERVED':
        return 'bg-slate-50 text-slate-700 border-slate-200';
      case 'ASSEMBLED':
      case 'IN_PROCESS':
      case 'IN_MODULE':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'IN_PACK':
      case 'IN_RACK':
      case 'SOLD':
        return 'bg-slate-100 text-slate-800 border-slate-200';
      case 'KARACHI_WAREHOUSE':
        return 'bg-emerald-50 text-emerald-800 border-emerald-200';
      case 'LAHORE_WAREHOUSE':
        return 'bg-amber-50 text-amber-800 border-amber-200';
      case 'FINISHED':
      case 'RELEASED':
      case 'DISPATCHED':
        return 'bg-emerald-50 text-emerald-800 border-emerald-300 font-bold';
      case 'QUARANTINED':
      
      case 'REJECTED':
      case 'SCRAP':
      case 'FAILED':
      case 'DAMAGED':
        return 'bg-red-50 text-red-700 border-red-200 font-bold';
      default:
        return 'bg-slate-100 text-slate-700 border-slate-200';
    }
  };

  const batteryById = new Map(batteries.map(battery => [battery.id, battery]));
  const moduleById = new Map(modules.map(module => [module.id, module]));
  const getCellDisplayStatus = (cell: CellItem) => {
    const issuedStatus = getIssuedDisplayStatus(cell);
    if (issuedStatus) return issuedStatus;
    return getCellInventoryStatus(cell, {
      warehouseLocation: warehouseCellStatuses[cell.id],
      isReusable: dashboardStats?.reusableCellIds?.includes(cell.id),
      hasModuleAssignment: Boolean(cell.assignedToModuleId),
      moduleBatteryId: cell.reservedForBatteryId,
      batteryStatus: (cell as any).assignedBatteryStatus,
      isInRack: Boolean((cell as any).isInRack) || String(cell.lifecycleStatus || '').toUpperCase() === 'IN_RACK',
    });
  };

  const getBmsDisplayStatus = (b: BMSItem) => {
    const issuedStatus = getIssuedDisplayStatus(b);
    if (issuedStatus) return issuedStatus;
    return warehouseEntityStatuses[`BMS:${b.id}`] || warehouseEntityStatuses[`BATTERY:${b.id}`] || b.status;
  };

  const getBmuDisplayStatus = (b: BMUItem) => {
    const issuedStatus = getIssuedDisplayStatus(b);
    if (issuedStatus) return issuedStatus;
    return warehouseEntityStatuses[`BMU:${b.id}`] || warehouseEntityStatuses[`BATTERY:${b.id}`] || b.status;
  };

  const getModuleDisplayStatus = (module: ModuleItem) => {
    const issuedStatus = getIssuedDisplayStatus(module);
    if (issuedStatus) return issuedStatus;
    const lifecycleStatus = String(module.lifecycleStatus || (module as any).lifecycle_status || '').toUpperCase();
    if (['IN_RACK', 'IN_PACK', 'SOLD', 'SCRAP'].includes(lifecycleStatus)) return lifecycleStatus;
    if (module.batteryId || (module as any).battery_id) return 'IN_PACK';
    if (String(module.status || '').toUpperCase() === 'PASSED') return 'IN_STOCK';
    return lifecycleStatus || 'IN_MODULE';
  };

  const getBatteryDisplayStatus = (battery: BatteryUnit, assignedRack?: any) => {
    const rackObj = assignedRack || racks.find(rack => (rack.batteryIds || []).includes(battery.id));
    const batteryLifecycleStatus = String(battery.lifecycleStatus || (battery as any).lifecycle_status || '').toUpperCase();
    if (String(rackObj?.status || '').toUpperCase() === 'SOLD'
      || String(battery.status || '').toUpperCase() === 'SOLD'
      || batteryLifecycleStatus === 'SOLD') return 'SOLD';
    const issuedStatus = getIssuedDisplayStatus(battery);
    if (issuedStatus) return issuedStatus;
    // An installed pack follows its rack's current warehouse location.
    if (rackObj) {
      const rackWarehouseStatus = warehouseEntityStatuses[`RACK:${rackObj.id}`];
      const rackNormalized = rackWarehouseStatus ? String(rackWarehouseStatus).toUpperCase() : '';
      if (rackNormalized.includes('WAREHOUSE')) return rackNormalized;
      const rackRawLoc = String(rackObj.location || '').toUpperCase();
      if (rackRawLoc.includes('KARACHI')) return 'KARACHI_WAREHOUSE';
      if (rackRawLoc.includes('LAHORE')) return 'LAHORE_WAREHOUSE';
    }

    const warehouseStatus = warehouseEntityStatuses[`BATTERY:${battery.id}`];
    const normalizedWarehouseStatus = warehouseStatus ? String(warehouseStatus).toUpperCase() : '';
    if (normalizedWarehouseStatus) return normalizedWarehouseStatus;

    const lifecycleStatus = String(battery.lifecycleStatus || battery.status || '').toUpperCase();
    if (['RELEASED', 'DISPATCHED', 'FINISHED'].includes(lifecycleStatus)) return 'IN_STOCK';
    if (['IN_STOCK', 'FLOOR_STOCK', 'IN_MODULE', 'IN_PACK', 'IN_RACK', 'SOLD', 'SCRAP', 'KARACHI_WAREHOUSE', 'LAHORE_WAREHOUSE'].includes(lifecycleStatus)) return lifecycleStatus;
    return String(battery.status || 'UNKNOWN').toUpperCase();
  };

  const getRackDisplayStatus = (rack: any) => {
    const issuedStatus = getIssuedDisplayStatus(rack);
    if (issuedStatus) return issuedStatus;
    return preferredLifecycleStatus(rack.status, warehouseEntityStatuses[`RACK:${rack.id}`]);
  };

  const formatCellStatus = (status: string) => {
    if (status.startsWith('ISSUED')) return status;
    if (status === 'KARACHI_WAREHOUSE') return 'Karachi Warehouse';
    if (status === 'LAHORE_WAREHOUSE') return 'Lahore Warehouse';
    return status;
  };

  const formatEntityStatus = (status: string) => {
    if (status.startsWith('ISSUED')) return status;
    if (status === 'KARACHI_WAREHOUSE') return 'Karachi Warehouse';
    if (status === 'LAHORE_WAREHOUSE') return 'Lahore Warehouse';
    if (status === 'FAILED') return 'DAMAGED';
    return status;
  };

  const normalizeStatus = (val?: string | null): string => {
    return String(val || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  };

  const matchesStatusFilter = (displayStatus: string, filter: string): boolean => {
    if (!filter) return true;
    if (filter === 'ISSUED') return displayStatus.startsWith('ISSUED');
    const normDisplay = normalizeStatus(displayStatus);
    const normFilter = normalizeStatus(filter);
    return normDisplay === normFilter || displayStatus === filter;
  };

  const filteredCells = cells.filter(c => {
    const internalSerial = (c.internalSerial || '').toLowerCase();
    const supplierBarcode = (c.supplierBarcode || '').toLowerCase();
    const supplierName = (c.supplierName || '').toLowerCase();
    const issuedTo = String(c.issuedToPerson || '').toLowerCase();
    const dept = String(c.issuedToDepartment || '').toLowerCase();
    const matchesSearch =
      !search ||
      internalSerial.includes(search.toLowerCase()) ||
      supplierBarcode.includes(search.toLowerCase()) ||
      supplierName.includes(search.toLowerCase()) ||
      issuedTo.includes(search.toLowerCase()) ||
      dept.includes(search.toLowerCase());
    const displayStatus = getCellDisplayStatus(c);
    const matchesStatus = matchesStatusFilter(displayStatus, statusFilter);
    return matchesSearch && matchesStatus;
  });

  const filteredBms = bmsUnits.filter(b => {
    const matchesSearch = !search
      || String(b.serialNumber || '').toLowerCase().includes(search.toLowerCase())
      || String(b.model || '').toLowerCase().includes(search.toLowerCase())
      || String(b.issuedToPerson || '').toLowerCase().includes(search.toLowerCase())
      || String(b.issuedToDepartment || '').toLowerCase().includes(search.toLowerCase());
    const displayStatus = getBmsDisplayStatus(b);
    const bucket = getControllerInventoryBucket(b.status);
    const matchesStatus = matchesStatusFilter(displayStatus, statusFilter) || matchesStatusFilter(bucket, statusFilter);
    return matchesSearch && matchesStatus;
  });

  const filteredBmus = bmuUnits.filter(b => {
    const matchesSearch = !search
      || String(b.serialNumber || '').toLowerCase().includes(search.toLowerCase())
      || String(b.model || '').toLowerCase().includes(search.toLowerCase())
      || String(b.issuedToPerson || '').toLowerCase().includes(search.toLowerCase())
      || String(b.issuedToDepartment || '').toLowerCase().includes(search.toLowerCase());
    const displayStatus = getBmuDisplayStatus(b);
    const bucket = getControllerInventoryBucket(b.status);
    const matchesStatus = matchesStatusFilter(displayStatus, statusFilter) || matchesStatusFilter(bucket, statusFilter);
    return matchesSearch && matchesStatus;
  });

  const filteredModules = modules.filter(m => {
    const matchesSearch = !search
      || m.serialNumber.toLowerCase().includes(search.toLowerCase())
      || String(m.issuedToPerson || '').toLowerCase().includes(search.toLowerCase())
      || String(m.issuedToDepartment || '').toLowerCase().includes(search.toLowerCase());
    const displayStatus = getModuleDisplayStatus(m);
    const matchesStatus = matchesStatusFilter(displayStatus, statusFilter);
    return matchesSearch && matchesStatus;
  });

  const filteredBatteries = batteries.filter(b => {
    const rawBattery = b as any;
    const serialNumber = String(rawBattery.serialNumber ?? rawBattery.serial_number ?? '').toLowerCase();
    const productName = String(rawBattery.productName ?? rawBattery.product_name ?? '').toLowerCase();
    const query = String(search ?? '').toLowerCase();
    const assignedRack = racks.find(rack => (rack.batteryIds || []).includes(b.id));
    const rackSerial = String(assignedRack?.serialNumber || assignedRack?.serial_number || '').toLowerCase();
    const matchesSearch = !query
      || serialNumber.includes(query)
      || productName.includes(query)
      || rackSerial.includes(query)
      || String(b.issuedToPerson || '').toLowerCase().includes(query)
      || String(b.issuedToDepartment || '').toLowerCase().includes(query);
    const displayStatus = getBatteryDisplayStatus(b, assignedRack);
    const matchesStatus = matchesStatusFilter(displayStatus, statusFilter);
    return matchesSearch && matchesStatus;
  });

  const filteredRacks = racks.filter(rack => {
    const displayStatus = getRackDisplayStatus(rack);
    const haystack = [
      rack.serialNumber,
      rack.serial_number,
      rack.rackTemplateCode,
      rack.rack_template_code,
      displayStatus,
      rack.location,
      rack.qrCode,
      rack.qr_code,
      rack.issuedToPerson,
      rack.issued_to_person,
      rack.issuedToDepartment,
      rack.issued_to_department,
    ].filter(Boolean).join(' ').toLowerCase();
    return (!search || haystack.includes(search.toLowerCase())) && matchesStatusFilter(displayStatus, statusFilter);
  });

  const displayedCells = statusFilter
    ? filteredCells.slice(0, (inventoryPage + 1) * INVENTORY_PAGE_SIZE)
    : filteredCells;
  const cachedStatusIds = statusFilter && !search ? getCachedStatusIds(activeTab, statusFilter) : undefined;
  const statusFilterTotal = cachedStatusIds?.length;
  const hasMoreDisplayedCells = statusFilter
    ? statusFilterTotal !== undefined ? displayedCells.length < statusFilterTotal : displayedCells.length < filteredCells.length
    : hasMoreInventory;
  const cellTotalLabel = statusFilter
    ? statusFilterTotal ?? filteredCells.length
    : !search
    ? allCellsCount
    : hasMoreInventory ? `${displayedCells.length}+` : displayedCells.length;

  const getTabItems = (tab: Tab): Array<{ id: string }> => {
    if (tab === 'CELLS') return filteredCells;
    if (tab === 'BMS') return filteredBms;
    if (tab === 'BMU') return filteredBmus;
    if (tab === 'MODULES') return filteredModules;
    if (tab === 'BATTERIES') return filteredBatteries;
    return filteredRacks;
  };

  const filteredInventoryItems = getTabItems(activeTab);
  const visibleItemLimit = (inventoryPage + 1) * INVENTORY_PAGE_SIZE;
  const displayedBms = statusFilter ? filteredBms.slice(0, visibleItemLimit) : filteredBms;
  const displayedBmus = statusFilter ? filteredBmus.slice(0, visibleItemLimit) : filteredBmus;
  const displayedModules = statusFilter ? filteredModules.slice(0, visibleItemLimit) : filteredModules;
  const displayedBatteries = statusFilter ? filteredBatteries.slice(0, visibleItemLimit) : filteredBatteries;
  const displayedRacks = statusFilter ? filteredRacks.slice(0, visibleItemLimit) : filteredRacks;
  const hasMoreDisplayedInventory = statusFilter
    ? activeTab === 'CELLS'
      ? statusFilterTotal !== undefined ? displayedCells.length < statusFilterTotal : displayedCells.length < filteredCells.length
      : statusFilterTotal !== undefined ? visibleItemLimit < statusFilterTotal : visibleItemLimit < filteredInventoryItems.length
    : hasMoreInventory;

  const toggleSelectItem = (tab: Tab, id: string) => {
    setSelectedIds(prev => {
      const current = prev[tab] ?? [];
      const next = current.includes(id) ? current.filter(item => item !== id) : [...current, id];
      return { ...prev, [tab]: next };
    });
  };

  const toggleSelectAll = (tab: Tab, items: Array<{ id: string }>) => {
    if (!items.length) return;

    setSelectedIds(prev => {
      const current = prev[tab] ?? [];
      const ids = items.map(item => item.id);
      const allSelected = ids.every(id => current.includes(id));
      const next = allSelected ? current.filter(id => !ids.includes(id)) : Array.from(new Set([...current, ...ids]));
      return { ...prev, [tab]: next };
    });
  };

  const activeTabSelectedCount = selectedIds[activeTab]?.length ?? 0;

  const handleDeleteSelected = async () => {
    if (!requireInventoryMutation('You do not have permission to delete inventory.')) return;
    const ids = selectedIds[activeTab] ?? [];
    if (ids.length === 0) return;

    const itemLabel = activeTab.slice(0, -1).toLowerCase();
    if (!await confirmAction('Delete inventory items?', `Delete ${ids.length} selected ${itemLabel}${ids.length > 1 ? 's' : ''}?`, 'Delete')) return;

    try {
      if (activeTab === 'CELLS') {
        await Promise.all(ids.map(id => api.deleteCell(id)));
      } else if (activeTab === 'BMS') {
        await Promise.all(ids.map(id => api.deleteBms(id)));
      } else if (activeTab === 'BMU') {
        await Promise.all(ids.map(id => api.deleteBmu(id)));
      } else if (activeTab === 'MODULES') {
        await Promise.all(ids.map(id => api.deleteModule(id)));
      } else if (activeTab === 'BATTERIES') {
        await Promise.all(ids.map(id => api.deleteBattery(id)));
      } else if (activeTab === 'RACKS') {
        await Promise.all(ids.map(id => api.deleteRack(id)));
      }

      setSelectedIds(prev => ({ ...prev, [activeTab]: [] }));
      triggerRefresh();
      addNotification('success', 'Delete Complete', `Deleted ${ids.length} selected items.`);
    } catch (err: any) {
      addNotification('error', 'Delete Failed', err.message || 'Unable to remove selected inventory item(s).');
    }
  };

  return (
    <div className="inventory-page flex-1 p-4 sm:p-6 space-y-5 overflow-y-auto max-w-7xl mx-auto">
      {/* Header */}
      <div className="inventory-header bg-white rounded-2xl shadow-sm border border-slate-200 p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 animate-card-enter">
        <div>
          <div className="flex items-center space-x-3.5">
            <span className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-xl shrink-0">
              <Boxes className="w-6 h-6" />
            </span>
            <div>
              <h1 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
                Manufacturing &amp; Warehouse Inventory
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Real-time material lifecycle tracking from raw cells to finished certified racks &amp; packs.
              </p>
            </div>
          </div>
        </div>
        <div className="inventory-tab-strip flex flex-wrap items-center gap-1.5 bg-slate-100/90 p-1.5 rounded-2xl text-xs font-bold border border-slate-200">
          <button onClick={() => { setActiveTab('CELLS'); setStatusFilter(''); }} className={`px-3.5 py-2 rounded-xl transition-all duration-200 ${activeTab === 'CELLS' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}>Cells ({cells.length})</button>
          <button onClick={() => { setActiveTab('BMS'); setStatusFilter(''); }} className={`px-3.5 py-2 rounded-xl transition-all duration-200 ${activeTab === 'BMS' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}>BMS ({bmsUnits.length})</button>
          <button onClick={() => { setActiveTab('BMU'); setStatusFilter(''); }} className={`px-3.5 py-2 rounded-xl transition-all duration-200 ${activeTab === 'BMU' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}>BMU ({bmuUnits.length})</button>
          <button onClick={() => { setActiveTab('MODULES'); setStatusFilter(''); }} className={`px-3.5 py-2 rounded-xl transition-all duration-200 ${activeTab === 'MODULES' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}>Modules ({modules.length})</button>
          <button onClick={() => { setActiveTab('BATTERIES'); setStatusFilter(''); }} className={`px-3.5 py-2 rounded-xl transition-all duration-200 ${activeTab === 'BATTERIES' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}>Batteries ({batteries.length})</button>
          <button onClick={() => { setActiveTab('RACKS'); setStatusFilter(''); }} className={`px-3.5 py-2 rounded-xl transition-all duration-200 ${activeTab === 'RACKS' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}>Racks ({racks.length})</button>
          <div className="w-[1px] h-5 bg-slate-300 mx-1 hidden sm:block" />
          <button
            onClick={() => setActiveView('issued')}
            className="px-3.5 py-2 rounded-xl transition-all bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-200 font-bold flex items-center gap-1.5"
            title="Open Dedicated Issued Hardware Ledger"
          >
            <UserCheck className="w-3.5 h-3.5 text-emerald-700" />
            <span>Issued Hardware</span>
          </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="inventory-toolbar bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col sm:flex-row gap-3 items-center justify-between">
        <div className="relative flex-1 w-full">
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={`Search ${activeTab.toLowerCase()} by serial, barcode, model...`}
            className="w-full pl-9 pr-4 py-2.5 text-xs bg-slate-50/70 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
          />
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
        </div>

        <div className="flex items-center space-x-2 w-full sm:w-auto">
          <Filter className="w-4 h-4 text-slate-400" />
          <select
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value)}
            className="px-3.5 py-2.5 text-xs font-semibold bg-slate-50/70 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
          >
            <option value="">All Statuses</option>
            <option value="ISSUED">ISSUED (ANY)</option>

            {activeTab === 'CELLS' ? (
              cellStatuses.map(status => <option key={status} value={status}>{formatCellStatus(status)}</option>)
            ) : activeTab === 'BMS' || activeTab === 'BMU' ? (
              <>
                <option value="AVAILABLE">AVAILABLE</option>
                <option value="USED">USED</option>
                <option value="DAMAGE">DAMAGE</option>
                <option value="REUSABLE">REUSABLE</option>
              </>
            ) : (
              <>
                <option value="IN_STOCK">IN STOCK</option>
                <option value="FLOOR_STOCK">FLOOR STOCK</option>
                <option value="IN_MODULE">IN MODULE</option>
                <option value="IN_PACK">IN PACK</option>
                <option value="IN_RACK">IN RACK</option>
                <option value="SOLD">SOLD</option>
                <option value="SCRAP">DAMAGE</option>
                <option value="AVAILABLE">AVAILABLE</option>
                <option value="RESERVED">RESERVED</option>
                <option value="IN_PROCESS">IN PROCESS</option>
                <option value="VALIDATING">VALIDATING</option>
                <option value="TESTING">TESTING</option>
                <option value="KARACHI_WAREHOUSE">Karachi Warehouse</option>
                <option value="LAHORE_WAREHOUSE">Lahore Warehouse</option>
                <option value="SCANNED">SCANNED</option>
                <option value="PASSED">PASSED</option>
                <option value="ASSEMBLED">ASSEMBLED</option>
                <option value="FINISHED">FINISHED</option>
                <option value="QUARANTINED">DAMAGE</option>
                <option value="FAILED">FAILED</option>
              </>
            )}
          </select>

          {activeTab === 'BATTERIES' && (
            <button
              type="button"
              onClick={() => void exportBatteryReport()}
              disabled={exportingBatteryReport}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-700 shadow-sm transition-colors hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700 disabled:cursor-wait disabled:opacity-60"
              title="Export battery inventory to Excel"
            >
              <Download className="h-3.5 w-3.5" />
              {exportingBatteryReport ? 'Exporting...' : 'Export Battery Report'}
            </button>
          )}
          {activeTab === 'RACKS' && (
            <button
              type="button"
              onClick={() => void exportRackReport()}
              disabled={exportingRackReport}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-700 shadow-sm transition-colors hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700 disabled:cursor-wait disabled:opacity-60"
              title="Export rack inventory to Excel"
            >
              <Download className="h-3.5 w-3.5" />
              {exportingRackReport ? 'Exporting...' : 'Export Rack Report'}
            </button>
          )}
          <button
            type="button"
            onClick={() => toggleSelectAll(activeTab, getTabItems(activeTab))}
            className="px-3.5 py-2.5 border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-bold rounded-xl transition-colors shrink-0"
          >
            {activeTabSelectedCount > 0 ? 'Clear all' : 'Select all'}
          </button>
          {activeTabSelectedCount > 0 && (
            <>
              <button
                type="button"
                onClick={() => void handleDeleteSelected()}
                className="px-3.5 py-2.5 bg-red-600 hover:bg-red-500 text-white text-xs font-bold rounded-xl transition-colors shrink-0"
              >
                Delete selected
              </button>
              <span className="text-[11px] font-medium text-slate-500">{activeTabSelectedCount} selected</span>
            </>
          )}
          {canManageInventory && activeTab === 'BMS' && (
            <button
              onClick={() => setShowBmsModal(true)}
              className="px-3.5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl flex items-center space-x-1.5 shadow-xs transition-colors shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Receive BMS Batch</span>
            </button>
          )}
          {canManageInventory && activeTab === 'BMU' && (
            <button
              onClick={() => setShowBmuModal(true)}
              className="px-3.5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl flex items-center space-x-1.5 shadow-xs transition-colors shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Receive BMU Batch</span>
            </button>
          )}
        </div>
      </div>

      {/* Dynamic Status Chips for non-CELL tabs */}
      {dashboardStats && activeTab !== 'CELLS' && (() => {
        const buckets: Array<{label: string; value: number}> = activeTab === 'MODULES'
          ? dashboardStats.moduleProgressBuckets || []
          : activeTab === 'BATTERIES'
            ? dashboardStats.batteryStatusBuckets || []
            : activeTab === 'RACKS'
              ? dashboardStats.rackStatusBuckets || []
              : activeTab === 'BMS'
                ? dashboardStats.bmsBuckets || []
                : dashboardStats.bmuBuckets || [];
        const visibleBuckets = buckets.map(bucket => {
          const label = String(bucket.label || '').trim();
          return {
            label,
            filterVal: label.toUpperCase().replace(/[\s-]+/g, '_'),
            value: Number(bucket.value) || 0,
          };
        }).filter(bucket => bucket.label);

        return (
          <div className="inventory-status-strip flex flex-wrap items-center gap-3">
            <div className="flex bg-slate-100 p-1 rounded-xl text-xs font-semibold border border-slate-200">
              <button
                onClick={() => setStatusFilter('')}
                className={`px-4 py-1.5 rounded-lg transition-all ${!statusFilter ? 'bg-white text-slate-900 shadow-sm font-bold' : 'text-slate-500 hover:text-slate-800'}`}
              >
                All {activeTab.charAt(0) + activeTab.slice(1).toLowerCase()}
              </button>
              {visibleBuckets.map(bucket => (
                <button
                  key={bucket.label}
                  onClick={() => setStatusFilter(bucket.filterVal)}
                  className={`px-4 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${statusFilter === bucket.filterVal ? 'bg-emerald-100 text-emerald-800 shadow-sm font-bold' : 'text-slate-500 hover:text-slate-800'}`}
                >
                  {bucket.label} ({bucket.value})
                </button>
              ))}
            </div>
          </div>
        );
      })()}


      {/* Tab Content Area with Enter Animation */}
      <div key={activeTab} className="space-y-4 animate-tab-enter">
      {/* CELLS — Used / All toggle + summary tiles */}
      {activeTab === 'CELLS' && (
        <div className="space-y-4">
          <div className="inventory-status-strip flex flex-wrap items-center justify-between gap-3">
            <div className="flex bg-slate-100 p-1 rounded-xl text-xs font-semibold border border-slate-200">
              <button
                onClick={() => setStatusFilter('')}
                className={`px-4 py-1.5 rounded-lg transition-all ${!statusFilter ? 'bg-white text-slate-900 shadow-sm font-bold' : 'text-slate-500 hover:text-slate-800'
                  }`}
              >
                All Cells ({allCellsCount ?? (cellCountsError ? 'Unavailable' : '…')})
              </button>
              {cellCountsError && (
                <RetryState compact title="Cell totals unavailable" message="The inventory count could not be loaded." onRetry={loadCellCounts} />
              )}
              {cellStatuses.map((status) => {
                const labelMapping: Record<string, string> = {
                  'IN_STOCK': 'In Stock',
                  'FLOOR_STOCK': 'Floor Stock',
                  'IN_MODULE': 'In Module',
                  'IN_PACK': 'In Pack',
                  'IN_RACK': 'In Rack',
                  'KARACHI_WAREHOUSE': 'Karachi Warehouse',
                  'LAHORE_WAREHOUSE': 'Lahore Warehouse',
                  'SOLD': 'Sold',
                  'SCRAP': 'Scrap',
                  'DAMAGE': 'Damage',
                  'REUSABLE': 'Reusable',
                  'ISSUED': 'Issued',
                };
                const expectedLabel = labelMapping[status];
                if (!expectedLabel) return null;
                const bucket = (dashboardStats?.cellBuckets || []).find((b: any) => b.label === expectedLabel);
                return (
                  <button
                    key={status}
                    onClick={() => setStatusFilter(status)}
                    className={`px-4 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${statusFilter === status ? 'bg-emerald-100 text-emerald-800 shadow-sm font-bold' : 'text-slate-500 hover:text-slate-800'}`}
                  >
                    {expectedLabel} ({bucket ? bucket.value : 0})
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => void exportCellReport()}
              disabled={exportingCells}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 shadow-sm transition-colors hover:border-emerald-200 hover:bg-emerald-50 hover:text-emerald-700 disabled:cursor-wait disabled:opacity-60"
              title="Export all cell statuses, barcodes, and serial numbers to Excel"
            >
              <Download className="h-3.5 w-3.5" />
              {exportingCells ? 'Exporting...' : 'Export Cell Report'}
            </button>
          </div>

          <div className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200 font-sans">
                  <tr>
                    <th className="px-3 py-3 w-10">
                      <input
                        type="checkbox"
                        checked={filteredCells.length > 0 && filteredCells.every(cell => selectedIds.CELLS.includes(cell.id))}
                        onChange={() => toggleSelectAll('CELLS', filteredCells)}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                    </th>
                    <th className="px-5 py-3">Internal Serial</th>
                    <th className="hidden px-5 py-3 md:table-cell">Supplier Barcode</th>
                    <th className="hidden px-5 py-3 md:table-cell">Manufacturer</th>
                    <th className="hidden px-5 py-3 md:table-cell">Battery Pack Serial</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3 text-right font-sans">QR / Trace</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedCells.map(cell => (
                    <tr key={cell.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-3 py-3.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.CELLS.includes(cell.id)}
                          onChange={() => toggleSelectItem('CELLS', cell.id)}
                          className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                      </td>
                      <td className="px-5 py-3.5"><span className="inline-flex items-center gap-1 font-bold text-slate-900">{cell.internalSerial}<CopyToClipboardButton value={cell.internalSerial} label="Copy cell serial number" /></span></td>
                      <td className="hidden px-5 py-3.5 text-slate-500 text-[11px] md:table-cell">{cell.supplierBarcode}</td>
                      <td className="hidden px-5 py-3.5 text-slate-700 font-sans md:table-cell">{cell.supplierName}</td>
                      <td className="hidden px-5 py-3.5 text-emerald-700 text-[11px] md:table-cell">
                        {cell.assignedBatterySerial ? (
                          <span className="inline-flex items-center gap-1 font-bold">
                            {cell.assignedBatterySerial}
                            <CopyToClipboardButton value={cell.assignedBatterySerial} label="Copy battery pack serial number" />
                            {cell.reservedForBatteryId && (
                              <button
                                type="button"
                                onClick={() => void editCellBatterySerial(cell)}
                                className="rounded-md p-1 text-slate-500 transition-colors hover:bg-emerald-50 hover:text-emerald-700"
                                title="Edit battery pack serial number"
                                aria-label="Edit battery pack serial number"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </span>
                        ) : '—'}
                      </td>
                      <td className="px-5 py-3.5 font-sans">
                        <span className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold border uppercase tracking-wider ${getStatusBadge(getCellDisplayStatus(cell))}`}>
                          {formatCellStatus(getCellDisplayStatus(cell))}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right space-x-1 font-sans">
                        <button
                          onClick={() => {
                            setQrData({
                              title: `Cell QR: ${cell.internalSerial}`,
                              qrPayload: cell.supplierBarcode,
                              serial: cell.internalSerial,
                              itemType: 'CELL',
                              metadata: {
                                SUPPLIER: cell.supplierName,
                                CAPACITY: `${cell.supplierCapacityAh} Ah`,
                                OCV: `${cell.supplierOcvV} V`,
                                IR: `${cell.supplierIrMilliOhm} mΩ`,
                                STATUS: getCellDisplayStatus(cell),
                              },
                            });
                            setQrModalOpen(true);
                          }}
                          className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                          title="Print QR"
                        >
                          <QrCode className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openIssueModal('CELL', cell.id, cell.internalSerial, cell, cell.supplierBarcode)}
                          className={`p-1.5 rounded-lg transition-colors ${
                            isItemIssued(cell)
                              ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                              : 'text-slate-500 hover:text-emerald-600 hover:bg-emerald-50'
                          }`}
                          title={isItemIssued(cell) ? `Issued to ${cell.issuedToPerson} (Click to manage/return)` : 'Issue Cell'}
                        >
                          <UserCheck className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => {
                            setQuickSearchQuery(cell.internalSerial);
                            setActiveView('traceability');
                          }}
                          className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                          title="Trace Genealogy"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 font-sans">
              <span className="text-[11px] font-medium text-slate-400">
                Showing {displayedCells.length} of {cellTotalLabel} cells
              </span>
              {hasMoreDisplayedCells && (
                <>
                  <button
                    type="button"
                    onClick={loadMoreInventory}
                    disabled={loading}
                    className="px-3.5 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 transition-colors"
                  >
                    {loading ? 'Loading...' : 'Load more 25'}
                  </button>
                  <button type="button" onClick={() => void loadAllInventory()} disabled={loading} className="ml-2 px-3.5 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 transition-colors">{loading ? 'Loading...' : 'Load all'}</button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* BMS TABLE */}
      {activeTab === 'BMS' && (
        <div className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200 font-sans">
                <tr>
                  <th className="px-3 py-3 w-10">
                    <input
                      type="checkbox"
                      checked={filteredBms.length > 0 && filteredBms.every(item => selectedIds.BMS.includes(item.id))}
                      onChange={() => toggleSelectAll('BMS', filteredBms)}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                  </th>
                  <th className="px-5 py-3">Serial Number</th>
                  <th className="px-5 py-3">Manufacturer</th>
                  <th className="px-5 py-3">Assigned Battery</th>
                  <th className="px-5 py-3">Date Added</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right font-sans">QR / Trace</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedBms.map(b => {
                  const assignedBatteryMatch = batteries.find(item =>
                    item.id === (b as any).assignedToBatteryId
                    || item.id === (b as any).reservedForBatteryId
                    || item.id === (b as any).reserved_for_battery_id
                    || item.bms?.id === b.id
                    || (item as any).bmsId === b.id
                    || (item as any).bms_id === b.id
                  );
                  const assignedBatterySerial = (b as any).assignedBatterySerial || assignedBatteryMatch?.serialNumber || 'NONE';
                  return (
                    <tr key={b.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-3 py-3.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.BMS.includes(b.id)}
                          onChange={() => toggleSelectItem('BMS', b.id)}
                          className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                      </td>
                      <td className="px-5 py-3.5"><span className="inline-flex items-center gap-1 font-bold text-slate-900">{b.serialNumber}<CopyToClipboardButton value={b.serialNumber} label="Copy BMS serial number" /></span></td>
                      <td className="px-5 py-3.5 text-slate-700 font-sans">{b.manufacturer || 'N/A'}</td>
                      <td className="px-5 py-3.5 text-emerald-700 font-sans">{assignedBatterySerial}</td>
                      <td className="px-5 py-3.5 text-slate-600 font-sans whitespace-nowrap">{(b.createdAt || (b as any).created_at) ? new Date(b.createdAt || (b as any).created_at).toLocaleDateString() : '-'}</td>
                      <td className="px-5 py-3.5 font-sans">
                        <span className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold border uppercase tracking-wider ${getStatusBadge(getBmsDisplayStatus(b))}`}>
                          {formatEntityStatus(getBmsDisplayStatus(b))}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right font-sans space-x-1">
                        <button
                          type="button"
                          onClick={() => openIssueModal('BMS', b.id, b.serialNumber, b)}
                          className={`p-1.5 rounded-lg transition-colors ${
                            isItemIssued(b)
                              ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                              : 'text-slate-500 hover:text-emerald-600 hover:bg-emerald-50'
                          }`}
                          title={isItemIssued(b) ? `Issued to ${b.issuedToPerson} (Click to manage/return)` : 'Issue BMS'}
                        >
                          <UserCheck className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => {
                            setQrData({
                              title: `BMS Controller QR: ${b.serialNumber}`,
                              qrPayload: `${b.serialNumber}|${b.manufacturer || 'N/A'}`,
                              serial: b.serialNumber,
                              itemType: 'BMS',
                              metadata: {
                                MANUFACTURER: b.manufacturer || 'N/A',
                                ASSIGNED_BATTERY: assignedBatterySerial,
                                STATUS: formatEntityStatus(getBmsDisplayStatus(b)),
                              },
                            });
                            setQrModalOpen(true);
                          }}
                          className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                        >
                          <QrCode className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => {
                            setQuickSearchQuery(b.serialNumber);
                            setActiveView('traceability');
                          }}
                          className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                          title="View Full Genealogy"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          onClick={async () => {
                            const serialNumber = await promptAction('BMS serial number', 'Enter the BMS serial number.', b.serialNumber, 'Save');
                            if (serialNumber === null) return;
                            const nextSerialNumber = serialNumber.trim();
                            if (!nextSerialNumber) {
                              addNotification('error', 'Update Failed', 'BMS serial number cannot be empty.');
                              return;
                            }
                            if (nextSerialNumber === b.serialNumber) return;
                            try {
                              await api.updateBms(b.id, { serialNumber: nextSerialNumber });
                              triggerRefresh();
                              addNotification('success', 'BMS Updated', 'The new serial number is now visible on linked battery and rack traceability.');
                            }
                            catch (err: any) { addNotification('error', 'Update Failed', err.message); }
                          }}
                          className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                          title="Edit BMS serial number"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          onClick={async () => {
                            if (!await confirmAction('Delete BMS?', `Delete BMS ${b.serialNumber}?`, 'Delete')) return;
                            try { await api.deleteBms(b.id); triggerRefresh(); }
                            catch (err: any) { addNotification('error', 'Delete Failed', err.message); }
                          }}
                          className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                          title="Delete BMS"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {hasMoreDisplayedInventory && activeTab === 'BMS' && (
            <div className="flex justify-center border-t border-slate-100 px-5 py-3">
              <button type="button" onClick={loadMoreInventory} disabled={loading} className="px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">
                {loading ? 'Loading...' : 'Load more 25'}
              </button>
              <button type="button" onClick={() => void loadAllInventory()} disabled={loading} className="ml-2 px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">{loading ? 'Loading...' : 'Load all'}</button>
            </div>
          )}
        </div>
      )}

      {/* BMU TABLE */}
      {activeTab === 'BMU' && (
        <div className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200 font-sans">
                <tr>
                  <th className="px-3 py-3 w-10">
                    <input
                      type="checkbox"
                      checked={filteredBmus.length > 0 && filteredBmus.every(item => selectedIds.BMU.includes(item.id))}
                      onChange={() => toggleSelectAll('BMU', filteredBmus)}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                  </th>
                  <th className="px-5 py-3">Serial Number</th>
                  <th className="px-5 py-3">Manufacturer</th>
                  <th className="px-5 py-3">Date Added</th>
                  <th className="px-5 py-3">Assigned Battery</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right font-sans">QR / Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedBmus.map(b => {
                  const assignedBatteryMatch = batteries.find(item =>
                    item.id === (b as any).assignedToBatteryId
                    || item.id === (b as any).reservedForBatteryId
                    || item.id === (b as any).reserved_for_battery_id
                    || item.bmu?.id === b.id
                    || (item as any).bmuId === b.id
                    || (item as any).bmu_id === b.id
                  );
                  const assignedBatterySerial = (b as any).assignedBatterySerial || assignedBatteryMatch?.serialNumber || 'NONE';
                  return (
                    <tr key={b.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-3 py-3.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.BMU.includes(b.id)}
                          onChange={() => toggleSelectItem('BMU', b.id)}
                          className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                      </td>
                      <td className="px-5 py-3.5"><span className="inline-flex items-center gap-1 font-bold text-slate-900">{b.serialNumber}<CopyToClipboardButton value={b.serialNumber} label="Copy BMU serial number" /></span></td>
                      <td className="px-5 py-3.5 text-slate-600 font-sans">{b.manufacturer || 'N/A'}</td>
                      <td className="px-5 py-3.5 text-slate-600 font-sans">{(b.createdAt || (b as any).created_at) ? new Date(b.createdAt || (b as any).created_at).toLocaleDateString() : '—'}</td>
                      <td className="px-5 py-3.5 text-emerald-700 font-sans">{assignedBatterySerial}</td>
                      <td className="px-5 py-3.5 font-sans"><span className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold border uppercase tracking-wider ${getStatusBadge(getBmuDisplayStatus(b))}`}>{formatEntityStatus(getBmuDisplayStatus(b))}</span></td>
                      <td className="px-5 py-3.5 text-right font-sans space-x-1">
                        <button
                          type="button"
                          onClick={() => openIssueModal('BMU', b.id, b.serialNumber, b)}
                          className={`p-1.5 rounded-lg transition-colors ${
                            isItemIssued(b)
                              ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                              : 'text-slate-500 hover:text-emerald-600 hover:bg-emerald-50'
                          }`}
                          title={isItemIssued(b) ? `Issued to ${b.issuedToPerson} (Click to manage/return)` : 'Issue BMU'}
                        >
                          <UserCheck className="w-4 h-4" />
                        </button>
                        <button onClick={() => { setQrData({ title: `BMU Controller QR: ${b.serialNumber}`, qrPayload: `${b.serialNumber}|${b.manufacturer || 'N/A'}`, serial: b.serialNumber, itemType: 'BMU', metadata: { MANUFACTURER: b.manufacturer || 'N/A', ASSIGNED_BATTERY: assignedBatterySerial, STATUS: formatEntityStatus(getBmuDisplayStatus(b)) } }); setQrModalOpen(true); }} className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors" title="Print QR"><QrCode className="w-4 h-4" /></button>
                        <button onClick={() => { setQuickSearchQuery(b.serialNumber); setActiveView('traceability'); }} className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors" title="View Full Genealogy"><Eye className="w-4 h-4" /></button>
                        <button onClick={async () => {
                          const serialNumber = await promptAction('BMU serial number', 'Enter the BMU serial number.', b.serialNumber, 'Save');
                          if (serialNumber === null) return;
                          const nextSerialNumber = serialNumber.trim();
                          if (!nextSerialNumber) {
                            addNotification('error', 'Update Failed', 'BMU serial number cannot be empty.');
                            return;
                          }
                          if (nextSerialNumber === b.serialNumber) return;
                          try {
                            await api.updateBmu(b.id, { serialNumber: nextSerialNumber });
                            triggerRefresh();
                            addNotification('success', 'BMU Updated', 'The new serial number is now visible on linked battery and rack traceability.');
                          } catch (err: any) { addNotification('error', 'Update Failed', err.message); }
                        }} className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors" title="Edit BMU serial number"><Pencil className="w-4 h-4" /></button>
                        <button onClick={async () => { if (!await confirmAction('Delete BMU?', `Delete BMU ${b.serialNumber}?`, 'Delete')) return; try { await api.deleteBmu(b.id); triggerRefresh(); } catch (err: any) { addNotification('error', 'Delete Failed', err.message); } }} className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors" title="Delete BMU"><Trash2 className="w-4 h-4" /></button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {hasMoreDisplayedInventory && activeTab === 'BMU' && (
            <div className="flex justify-center border-t border-slate-100 px-5 py-3">
              <button type="button" onClick={loadMoreInventory} disabled={loading} className="px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">
                {loading ? 'Loading...' : 'Load more 25'}
              </button>
              <button type="button" onClick={() => void loadAllInventory()} disabled={loading} className="ml-2 px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">{loading ? 'Loading...' : 'Load all'}</button>
            </div>
          )}
        </div>
      )}

      {/* MODULES TABLE */}
      {activeTab === 'MODULES' && (
        <div className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200 font-sans">
                <tr>
                  <th className="px-3 py-3 w-10">
                    <input
                      type="checkbox"
                      checked={filteredModules.length > 0 && filteredModules.every(item => selectedIds.MODULES.includes(item.id))}
                      onChange={() => toggleSelectAll('MODULES', filteredModules)}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                  </th>
                  <th className="px-5 py-3">Module Serial</th>
                  <th className="px-5 py-3">Assigned Battery</th>
                  <th className="px-5 py-3">Cells Count</th>
                  <th className="px-5 py-3">Date Added</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right font-sans">QR / Trace</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedModules.map(m => {
                  const editModuleSerial = async () => {
                    const currentSuffix = String(m.serialNumber).match(/-(\d{5})$/)?.[1] || '';
                    const nextSuffix = (await promptAction('Module serial suffix', `Enter the last 5 digits for ${m.serialNumber}:`, currentSuffix, 'Save'))?.trim() || '';
                    if (!nextSuffix) return;
                    if (!/^\d{5}$/.test(nextSuffix)) {
                      addNotification('error', 'Invalid Serial', 'Module serial suffix must contain exactly 5 digits.');
                      return;
                    }
                    if (nextSuffix === currentSuffix) return;
                    try {
                      await api.updateModuleSerial(m.id, nextSuffix);
                      addNotification('success', 'Module Serial Updated', `Module serial changed to ${m.serialNumber.replace(/-\d{5}$/, `-${nextSuffix}`)}.`);
                      triggerRefresh();
                    } catch (error: any) {
                      addNotification('error', 'Serial Update Failed', error.message || 'Could not update module serial.');
                    }
                  };
                  return (
                    <tr key={m.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-3 py-3.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.MODULES.includes(m.id)}
                          onChange={() => toggleSelectItem('MODULES', m.id)}
                          className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                        />
                      </td>
                      <td className="px-5 py-3.5"><span className="inline-flex items-center gap-1 font-bold text-slate-900">{m.serialNumber}<CopyToClipboardButton value={m.serialNumber} label="Copy module serial number" /></span></td>
                      <td className="px-5 py-3.5 text-slate-600">{m.assignedBatterySerial || 'Not assigned'}</td>
                      <td className="px-5 py-3.5 font-bold text-slate-800">{m.cellCount ?? m.cells?.length ?? 0} cells</td>
                      <td className="px-5 py-3.5 text-slate-600 font-sans whitespace-nowrap">{(m.createdAt || (m as any).created_at) ? new Date(m.createdAt || (m as any).created_at).toLocaleDateString() : '-'}</td>
                      <td className="px-5 py-3.5 font-sans">
                        <span className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold border uppercase tracking-wider ${getStatusBadge(getModuleDisplayStatus(m))}`}>
                          {getModuleDisplayStatus(m)}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right font-sans">
                        <button
                          type="button"
                          onClick={() => openIssueModal('MODULE', m.id, m.serialNumber, m, m.qrCode)}
                          className={`p-1.5 rounded-lg transition-colors ${
                            isItemIssued(m)
                              ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                              : 'text-slate-500 hover:text-emerald-600 hover:bg-emerald-50'
                          }`}
                          title={isItemIssued(m) ? `Issued to ${m.issuedToPerson} (Click to manage/return)` : 'Issue Module'}
                        >
                          <UserCheck className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => {
                            setQrData({
                              title: `Module QR Label: ${m.serialNumber}`,
                              qrPayload: m.qrCode,
                              serial: m.serialNumber,
                              itemType: 'MODULE',
                              metadata: {
                                CELLS: m.cellCount ?? m.cells.length,
                                STATUS: getModuleDisplayStatus(m),
                              },
                            });
                            setQrModalOpen(true);
                          }}
                          className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                          title="Print QR"
                        >
                          <QrCode className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => {
                            setQuickSearchQuery(m.serialNumber);
                            setActiveView('traceability');
                          }}
                          className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                          title="View Full Genealogy"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => {
                            setActiveModuleId(m.id);
                            setActiveView('workflow-module');
                            addNotification('info', 'Module cells opened', `Editing cells for ${m.serialNumber}.`);
                          }}
                          className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                          title="Edit module cells"
                        >
                          <Layers className="w-4 h-4" />
                        </button>
                        <button
                          onClick={editModuleSerial}
                          className="p-1.5 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                          title="Edit module serial"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => { setActiveModuleId(m.id); setActiveView('workflow-module'); }}
                          className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                          title="Edit module details"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          onClick={async () => {
                            if (!await confirmAction('Delete module?', `Delete module ${m.serialNumber}?`, 'Delete')) return;
                            try { await api.deleteModule(m.id); triggerRefresh(); }
                            catch (err: any) { addNotification('error', 'Delete Failed', err.message); }
                          }}
                          className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                          title="Delete module"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {hasMoreDisplayedInventory && (
            <div className="flex justify-center border-t border-slate-100 px-5 py-3">
              <button type="button" onClick={loadMoreInventory} disabled={loading} className="px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">
                {loading ? 'Loading...' : 'Load more 25'}
              </button>
              <button type="button" onClick={() => void loadAllInventory()} disabled={loading} className="ml-2 px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">{loading ? 'Loading...' : 'Load all'}</button>
            </div>
          )}
        </div>
      )}

      {/* BATTERIES TABLE */}
      {activeTab === 'BATTERIES' && (
        <div className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead className="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200 font-sans">
                <tr>
                  <th className="px-3 py-3 w-10">
                    <input
                      type="checkbox"
                      checked={filteredBatteries.length > 0 && filteredBatteries.every(item => selectedIds.BATTERIES.includes(item.id))}
                      onChange={() => toggleSelectAll('BATTERIES', filteredBatteries)}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                  </th>
                  <th className="px-5 py-3">Pack Serial</th>
                  <th className="px-5 py-3">Rack Serial</th>
                  <th className="px-5 py-3">BMS Serial</th>
                  <th className="px-5 py-3">BMU Serial</th>
                  <th className="px-5 py-3">Progress</th>
                  <th className="px-5 py-3">Date Added</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right font-sans">QR / Trace</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedBatteries.map(b => {
                  const assignedRack = racks.find(rack => (rack.batteryIds || []).includes(b.id));
                  const rackSerial = assignedRack?.serialNumber || assignedRack?.serial_number;
                  const editBatterySerial = async () => {
                    const currentSerial = b.serialNumber;
                    const capacityToken = batterySerialCapacityToken(b.packTemplateCode || currentSerial);
                    const nextSerial = await promptAction(`Battery serial number (must contain ${capacityToken})`, 'Enter the new battery serial number.', currentSerial, 'Save');
                    if (nextSerial === null) return;
                    const normalizedSerial = nextSerial.trim().toUpperCase();
                    if (!normalizedSerial) {
                      addNotification("error", "Serial update failed", "Battery serial number cannot be empty.");
                      return;
                    }
                    if (!normalizedSerial.includes(capacityToken)) {
                      addNotification("error", "Serial update failed", `Battery serial must include ${capacityToken}.`);
                      return;
                    }
                    if (normalizedSerial === currentSerial) return;

                    try {
                      await api.updateBattery(b.id, { serialNumber: normalizedSerial });
                      addNotification('success', 'Battery Serial Updated', `Battery serial changed to ${normalizedSerial}.`);
                      triggerRefresh();
                    } catch (error: any) {
                      addNotification('error', 'Serial Update Failed', error.message || 'Could not update battery serial.');
                    }
                  };

                  return (
                  <tr key={b.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="px-3 py-3.5">
                      <input
                        type="checkbox"
                        checked={selectedIds.BATTERIES.includes(b.id)}
                        onChange={() => toggleSelectItem('BATTERIES', b.id)}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                    </td>
                    <td className="px-5 py-3.5"><span className="inline-flex items-center gap-1 font-bold text-slate-900">{displayBatterySerial(b.serialNumber)}<CopyToClipboardButton value={b.serialNumber} label="Copy battery serial number" /></span></td>
                    <td className="px-5 py-3.5 text-emerald-700">
                      {rackSerial ? (
                        <span className="inline-flex items-center gap-1 font-bold">
                          {displayRackSerial(rackSerial)}
                          <CopyToClipboardButton value={rackSerial} label="Copy rack serial number" />
                        </span>
                      ) : (
                        'NONE'
                      )}
                    </td>
                    <td className="px-5 py-3.5 text-emerald-700">{b.bms?.serialNumber || 'NONE'}</td>
                    <td className="px-5 py-3.5 text-emerald-700">{b.bmu?.serialNumber || 'NONE'}</td>
                    <td className="px-5 py-3.5 font-bold text-emerald-600">{b.progressPercent}%</td>
                    <td className="px-5 py-3.5 text-slate-600 font-sans whitespace-nowrap">{(b.createdAt || (b as any).created_at) ? new Date(b.createdAt || (b as any).created_at).toLocaleDateString() : '-'}</td>
                    <td className="px-5 py-3.5 font-sans">
                      <span className={`px-2.5 py-0.5 rounded-md text-[10px] font-bold border uppercase tracking-wider ${getStatusBadge(getBatteryDisplayStatus(b, assignedRack))}`}>
                        {formatEntityStatus(getBatteryDisplayStatus(b, assignedRack))}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right space-x-1 font-sans">
                      <button
                        type="button"
                        onClick={() => openIssueModal('BATTERY', b.id, b.serialNumber, b, b.qrCode)}
                        className={`p-1.5 rounded-lg transition-colors ${
                          isItemIssued(b)
                            ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                            : 'text-slate-500 hover:text-emerald-600 hover:bg-emerald-50'
                        }`}
                        title={isItemIssued(b) ? `Issued to ${b.issuedToPerson} (Click to manage/return)` : 'Issue Battery Pack'}
                      >
                        <UserCheck className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => {
                          setQrData({
                            title: `Battery Pack Compliance QR: ${b.serialNumber}`,
                            qrPayload: b.qrCode,
                            serial: b.serialNumber,
                            itemType: 'BATTERY',
                            metadata: {
                              PRODUCT: b.productName,
                              MODULES: b.modules?.length ?? 0,
                              BMS: b.bms?.serialNumber || 'N/A',
                              STATUS: formatEntityStatus(getBatteryDisplayStatus(b)),
                            },
                          });
                          setQrModalOpen(true);
                        }}
                        className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                        title="Print QR"
                      >
                        <QrCode className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => {
                          setQuickSearchQuery(b.serialNumber);
                          setActiveView('traceability');
                        }}
                        className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                        title="View Full Genealogy"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <button
                        onClick={async () => {
                          setReportBattery(b);
                          const needsCells = (b.modules || []).some(m => !m.cells || m.cells.length === 0);
                          if (needsCells) {
                            try {
                              const detail = await api.getBattery(b.id);
                              if (detail?.battery) {
                                setReportBattery(detail.battery);
                              }
                            } catch {
                              // Keep summary battery if detail fetch fails
                            }
                          }
                        }}
                        className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                        title="Export reports"
                      >
                        <Download className="w-4 h-4" />
                      </button>
                      <button
                        onClick={editBatterySerial}
                        className="p-1.5 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                        title="Edit battery serial"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        onClick={() => {
                          setActiveBatteryId(b.id);
                          setBatteryBuilderEditRequested(true);
                          setActiveView('workflow-pack');
                          addNotification('info', 'Battery Assembly Opened', `Opening auto battery pack assembly for ${b.serialNumber}.`);
                        }}
                        className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors"
                        title="Open battery assembly"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        onClick={async () => {
                          if (!await confirmAction('Delete battery?', `Delete battery ${b.serialNumber}? Its cells will return to available inventory, while linked modules, BMS/BMU records, and battery data will be permanently removed.`, 'Delete')) return;
                          try { await api.deleteBattery(b.id); triggerRefresh(); }
                          catch (err: any) { addNotification('error', 'Delete Failed', err.message); }
                        }}
                        className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                        title="Delete battery"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {hasMoreDisplayedInventory && (
            <div className="flex justify-center border-t border-slate-100 px-5 py-3">
              <button type="button" onClick={loadMoreInventory} disabled={loading} className="px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">
                {loading ? 'Loading...' : 'Load more 25'}
              </button>
              <button type="button" onClick={() => void loadAllInventory()} disabled={loading} className="ml-2 px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">{loading ? 'Loading...' : 'Load all'}</button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'RACKS' && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-3 w-10">
                    <input type="checkbox" checked={filteredRacks.length > 0 && filteredRacks.every(item => selectedIds.RACKS.includes(item.id))} onChange={() => toggleSelectAll('RACKS', filteredRacks)} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
                  </th>
                  <th className="px-5 py-3">Rack Serial</th>
                  <th className="px-5 py-3">Type</th>
                  <th className="px-5 py-3">Capacity</th>
                  <th className="px-5 py-3">Packs</th>
                  <th className="px-5 py-3">Location</th>
                  <th className="px-5 py-3">Date Added</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3">Factory Inspection</th>
                  <th className="px-5 py-3">QR / Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {displayedRacks.map(rack => {
                  const serial = rack.serialNumber || rack.serial_number || rack.id;
                  const template = rack.rackTemplateCode || rack.rack_template_code || '-';
                  const displaySerial = displayRackSerial(serial);
                  const displayTemplate = displayRackTemplate(template, rack);
                  const status = getRackDisplayStatus(rack);
                  const canEditRackPacks = !isItemIssued(rack);
                  const isCab = rack.shellType === 'CABINET' || String(template).includes('CAB') || String(serial).includes('CAB') || ['RACK_45KWH', 'RACK_60KWH', 'RACK_70KWH', 'RACK_75KWH'].includes(String(template));
                  const serialCapMatch = String(serial).match(/(?:RACK|CAB)-(\d+(?:\.\d+)?)KWH/i);
                  const effectiveCap = Number(rack.actualCapacityKwh || (serialCapMatch ? parseFloat(serialCapMatch[1]) : 0));
                  const inferredMaxSlots = (effectiveCap >= 75)
                    ? 10
                    : (effectiveCap === 67.5 || effectiveCap === 52.5 || String(template).includes('70KWH'))
                    ? 9
                    : (effectiveCap === 60 || String(template).includes('60KWH'))
                    ? 8
                    : (effectiveCap === 45 || String(template).includes('45KWH'))
                    ? 6
                    : 5;
                  const installedPacks = rack.installedPackCount ?? rack.batteryIds?.length ?? rack.requiredPackCount ?? (effectiveCap > 0 ? Math.round(effectiveCap / (isCab || effectiveCap > 30 ? 7.5 : 5.0)) : 5);
                  const maxPacks = Math.max(installedPacks, Number(rack.maxPackCapacity ?? rack.max_pack_capacity ?? rack.requiredPackCount ?? inferredMaxSlots));
                  return (
                    <tr key={rack.id} className="hover:bg-slate-50/70">
                      <td className="px-3 py-3.5">
                        <input type="checkbox" checked={selectedIds.RACKS.includes(rack.id)} onChange={() => toggleSelectItem('RACKS', rack.id)} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
                      </td>
                      <td className="px-5 py-3.5"><span className="inline-flex items-center gap-1 font-mono font-bold text-slate-900">{displaySerial}<CopyToClipboardButton value={String(serial)} label="Copy rack serial number" /></span></td>
                      <td className="px-5 py-3.5">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${isCab ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'}`}>
                          {isCab ? 'CABINET' : 'RACK'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 font-bold text-emerald-800">{displayTemplate}</td>
                      <td className="px-5 py-3.5 text-slate-600 font-medium">{installedPacks} / {maxPacks}</td>
                      <td className="px-5 py-3.5 text-slate-600">{rack.location || '-'}</td>
                      <td className="px-5 py-3.5 text-slate-600 whitespace-nowrap">{(rack.createdAt || rack.created_at) ? new Date(rack.createdAt || rack.created_at).toLocaleDateString() : '-'}</td>
                      <td className="px-5 py-3.5"><span className={`rounded-md border px-2.5 py-0.5 text-[10px] font-bold uppercase ${getStatusBadge(status)}`}>{status}</span></td>
                      <td className="px-5 py-3.5">
                        {rack.inspectionReport ? (
                          <button
                            type="button"
                            onClick={() => setInspectionRack(rack)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 text-[11px] font-bold transition-colors"
                            title="View calibration & test measurements"
                          >
                            <FileCheck className="w-3.5 h-3.5" />
                            <span>View Report</span>
                            {rack.inspectionReport.pdfFileName && (
                              <FileText className="w-3 h-3 text-emerald-600" />
                            )}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setInspectionRack(rack)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-50 text-slate-400 hover:bg-slate-100 text-[11px] font-medium border border-slate-200 transition-colors"
                            title="No formal report recorded - click for details"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>No Report</span>
                          </button>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-right font-sans space-x-1">
                        <button
                          type="button"
                          onClick={() => openIssueModal('RACK', rack.id, String(displaySerial), rack, (rack as any).qr_code || rack.qrCode)}
                          className={`p-1.5 rounded-lg transition-colors ${
                            isItemIssued(rack)
                              ? 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                              : 'text-slate-500 hover:text-emerald-600 hover:bg-emerald-50'
                          }`}
                          title={isItemIssued(rack) ? `Issued to ${rack.issuedToPerson} (Click to manage/return)` : 'Issue Rack'}
                        >
                          <UserCheck className="w-4 h-4" />
                        </button>
                        <button onClick={() => { setQuickSearchQuery(serial); setActiveView('traceability'); }} className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors" title="View rack traceability"><Eye className="w-4 h-4" /></button>
                        <button
                          type="button"
                          onClick={() => setFatReportRack(rack)}
                          className="p-1.5 text-slate-500 hover:text-sky-600 hover:bg-sky-50 rounded-lg transition-colors"
                          title="Export FAT Completion Card (70x100mm)"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button onClick={() => { setQrData({ title: `Rack QR: ${displaySerial}`, qrPayload: rack.qrCode || rack.qr_code || `${serial}|RACK:${rack.id}`, serial: displaySerial, itemType: 'RACK', metadata: { TEMPLATE: displayTemplate, LOCATION: rack.location || '-', STATUS: status } }); setQrModalOpen(true); }} className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors" title="Print QR"><QrCode className="w-4 h-4" /></button>
                        <button onClick={() => { setRackEditTarget(rack); setRackEditSuffix(String(serial).match(/-(\d{4})$/)?.[1] || ''); }} className="p-1.5 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors" title="Edit rack serial"><Pencil className="w-4 h-4" /></button>
                        <button disabled={!canEditRackPacks} onClick={() => { setRackAssemblyEditId(rack.id); setActiveView('rack-assembly'); }} className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-30" title={!canEditRackPacks ? 'Return this issued rack before editing its packs' : 'Edit rack packs'}><Pencil className="w-4 h-4" /></button>
                        <button onClick={async () => { if (!await confirmAction('Delete rack?', `Delete rack ${displaySerial}? Its connected packs will be returned to inventory.`, 'Delete')) return; try { await api.deleteRack(rack.id); triggerRefresh(); } catch (err: any) { addNotification('error', 'Delete Failed', err.message); } }} className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors" title="Delete rack"><Trash2 className="w-4 h-4" /></button>
                      </td>
                    </tr>
                  );
                })}
                {!loading && filteredRacks.length === 0 && <tr><td colSpan={8} className="px-5 py-12 text-center text-xs text-slate-400">No racks recorded.</td></tr>}
              </tbody>
            </table>
          </div>
          {hasMoreDisplayedInventory && (
            <div className="flex justify-center border-t border-slate-100 px-5 py-3">
              <button type="button" onClick={loadMoreInventory} disabled={loading} className="px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">
                {loading ? 'Loading...' : 'Load more 25'}
              </button>
              <button type="button" onClick={() => void loadAllInventory()} disabled={loading} className="ml-2 px-4 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-50 disabled:cursor-wait disabled:opacity-60">{loading ? 'Loading...' : 'Load all'}</button>
            </div>
          )}
        </div>
      )}
      </div>

      {/* QR Modal */}
      {qrData && (
        <QRCodeModal
          isOpen={qrModalOpen}
          onClose={() => setQrModalOpen(false)}
          title={qrData.title}
          qrPayload={qrData.qrPayload}
          serialNumber={qrData.serial}
          itemType={qrData.itemType}
          metadata={qrData.metadata}
        />
      )}

      <BatteryReportModal
        isOpen={Boolean(reportBattery)}
        onClose={() => setReportBattery(null)}
        battery={reportBattery}
      />

      <RackInspectionModal
        isOpen={Boolean(inspectionRack)}
        onClose={() => setInspectionRack(null)}
        rack={inspectionRack}
        onSave={async report => {
          if (!inspectionRack) return;
          const savedReport = await api.saveRackInspectionReport(inspectionRack.id, report);
          setInspectionRack((current: any) => current?.id === inspectionRack.id ? { ...current, inspectionReport: savedReport } : current);
          triggerRefresh();
          addNotification('success', 'Report Saved', `Inspection report saved for ${inspectionRack.serialNumber || inspectionRack.id}.`);
        }}
      />

      {rackEditTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div>
              <h3 className="text-base font-black text-slate-900">Edit Rack</h3>
              <p className="mt-1 text-xs text-slate-500">Update the last four digits of {rackEditTarget.serialNumber || rackEditTarget.id}.</p>
            </div>
            <label className="block text-xs font-bold text-slate-700">Serial suffix
              <input autoFocus inputMode="numeric" maxLength={4} value={rackEditSuffix} onChange={event => setRackEditSuffix(event.target.value.replace(/\D/g, '').slice(0, 4))} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 font-mono text-sm" />
            </label>
            <p className="text-[11px] text-slate-500">Installed packs and rack configuration stay unchanged.</p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRackEditTarget(null)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600">Cancel</button>
              <button type="button" onClick={() => void saveRackEdit()} disabled={rackEditSaving || rackEditSuffix.length !== 4} className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">{rackEditSaving ? 'Saving…' : 'Save rack'}</button>
            </div>
          </div>
        </div>
      )}

      <RackFatReportModal
        isOpen={Boolean(fatReportRack)}
        onClose={() => setFatReportRack(null)}
        rack={fatReportRack}
      />

      {/* Receive BMS Batch Modal */}
      {showBmsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4 border border-slate-200">
            <div className="flex items-center space-x-3">
              <span className="p-2.5 bg-emerald-50 text-emerald-700 rounded-xl border border-emerald-100">
                <Cpu className="w-5 h-5" />
              </span>
              <div>
                <h3 className="text-base font-black text-slate-900">Receive BMS Inventory Batch</h3>
                <p className="text-xs text-slate-500">Ingest certified Battery Management System units</p>
              </div>
            </div>

            <form onSubmit={handleIngestBms} className="space-y-4 pt-2">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Batch Quantity (Units)</label>
                <input
                  type="number"
                  min="1"
                  value={bmsCount}
                  onChange={e => setBmsCount(Math.max(1, parseInt(e.target.value) || 1))}
                  className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  required
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input value={bmsManufacturer} onChange={e => setBmsManufacturer(e.target.value)} placeholder="Manufacturer name" className="px-3.5 py-2.5 text-xs border border-slate-200 rounded-xl" required />
                <input value={bmsBatchNumber} onChange={e => setBmsBatchNumber(e.target.value)} placeholder="Supplier batch number" className="px-3.5 py-2.5 text-xs border border-slate-200 rounded-xl" required />
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-700">Bulk Paste Serial / Barcode Values</label>
                <textarea
                  value={bmsSerials}
                  onChange={e => {
                    const next = e.target.value;
                    setBmsSerials(next);
                    const parsed = next
                      .split(/[\n,;]+/)
                      .map(value => value.trim())
                      .filter(Boolean)
                      .filter((value, index, arr) => arr.findIndex(item => item.toUpperCase() === value.toUpperCase()) === index);
                    if (parsed.length > 0) setBmsCount(parsed.length);
                  }}
                  rows={5}
                  placeholder="Paste serials one per line or separated by commas"
                  className="w-full min-h-28 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 resize-none"
                />
                <button type="button" onClick={() => setSerialScanner('BMS')} className="flex items-center gap-2 px-3 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg"><QrCode className="w-4 h-4" /> Scan BMS Serial</button>
              </div>

              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowBmsModal(false)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={ingestingBms}
                  className="px-5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 rounded-xl shadow-xs transition-colors flex items-center space-x-1.5"
                >
                  <span>{ingestingBms ? 'Receiving...' : `Receive ${bmsCount} Units`}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showBmuModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4 border border-slate-200">
            <div className="flex items-center space-x-3"><span className="p-2.5 bg-emerald-50 text-emerald-700 rounded-xl border border-emerald-100"><Cpu className="w-5 h-5" /></span><div><h3 className="text-base font-black text-slate-900">Receive BMU Inventory Batch</h3><p className="text-xs text-slate-500">Ingest certified Battery Management Unit controllers</p></div></div>
            <form onSubmit={handleIngestBmu} className="space-y-4 pt-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3"><input value={bmuManufacturer} onChange={e => setBmuManufacturer(e.target.value)} placeholder="Manufacturer name" className="px-3.5 py-2.5 text-xs border border-slate-200 rounded-xl" required /><input value={bmuBatchNumber} onChange={e => setBmuBatchNumber(e.target.value)} placeholder="Supplier batch number" className="px-3.5 py-2.5 text-xs border border-slate-200 rounded-xl" required /></div>
              <div className="space-y-2"><label className="block text-xs font-bold text-slate-700">Bulk Paste Serial / Barcode Values</label><textarea value={bmuSerials} onChange={e => { const next = e.target.value; setBmuSerials(next); const parsed = next.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean); if (parsed.length > 0) setBmuCount(parsed.length); }} rows={5} placeholder="Paste serials one per line or separated by commas" className="w-full min-h-28 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-mono text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 resize-none" /></div>
              <div><label className="block text-xs font-bold text-slate-700 mb-1">Batch Quantity (Units)</label><input type="number" min="1" value={bmuCount} onChange={e => setBmuCount(Math.max(1, parseInt(e.target.value) || 1))} className="w-full px-3.5 py-2.5 text-xs font-mono border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500" required /></div>
              <button type="button" onClick={() => setSerialScanner('BMU')} className="flex items-center gap-2 px-3 py-2 text-xs font-bold text-emerald-700 border border-emerald-200 rounded-lg"><QrCode className="w-4 h-4" /> Scan BMU Serial</button>
              <div className="flex justify-end space-x-2 pt-2 border-t border-slate-100"><button type="button" onClick={() => setShowBmuModal(false)} className="px-4 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors">Cancel</button><button type="submit" disabled={ingestingBmu} className="px-5 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 rounded-xl shadow-xs transition-colors">{ingestingBmu ? 'Receiving...' : `Receive ${bmuCount} Units`}</button></div>
            </form>
          </div>
        </div>
      )}
      <ScannerModal
        isOpen={serialScanner !== null}
        onClose={() => setSerialScanner(null)}
        title={`Scan ${serialScanner || ''} Serial / Barcode`}
        onScan={value => {
          if (serialScanner === 'BMS') setBmsSerials(current => current ? `${current}\n${value}` : value);
          if (serialScanner === 'BMU') setBmuSerials(current => current ? `${current}\n${value}` : value);
          setSerialScanner(null);
        }}
      />

      {issueTarget && (
        <IssueModal
          isOpen={issueModalOpen}
          onClose={() => {
            setIssueModalOpen(false);
            setIssueTarget(null);
          }}
          entityType={issueTarget.entityType}
          entityId={issueTarget.entityId}
          serialNumber={issueTarget.serialNumber}
          barcode={issueTarget.barcode}
          currentIssuance={issueTarget.currentIssuance}
          onSuccess={() => {
            triggerRefresh();
            void loadInventory(inventoryPage);
          }}
        />
      )}
    </div>
  );
};
