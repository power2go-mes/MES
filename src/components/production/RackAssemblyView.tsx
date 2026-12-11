import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { api } from '../../services/api';
import { BatteryUnit, RackUnit, RackShellTemplate } from '../../types';
import {
  ArrowRight,
  ArrowLeft,
  PackageCheck,
  QrCode,
  RefreshCw,
  Truck,
  Zap,
  Server,
  Layers,
  Boxes,
  CheckCircle2,
  Info,
  Sliders,
  Check,
  FileText,
  Upload,
  X,
  FileCheck
} from 'lucide-react';
import { QRCodeModal } from '../common/QRCodeModal';
import { ScannerModal } from '../common/ScannerModal';
import { normalizeRackSerial } from '../../lib/rackNaming';

const displayRackSerial = normalizeRackSerial;

export const RackAssemblyView: React.FC = () => {
  const { addNotification, setActiveView, refreshKey, triggerRefresh, rackAssemblyEditId, setRackAssemblyEditId, confirmAction } = useApp();
  const { hasPermission } = useAuth();

  // Step state: 1 = Choose Voltage, 2 = Choose Shell, 3 = Flexible 2D Pack Builder
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedVoltage, setSelectedVoltage] = useState<'LV' | 'HV'>('LV');
  const [selectedShell, setSelectedShell] = useState<RackShellTemplate | null>(null);
  const [shellTemplates, setShellTemplates] = useState<RackShellTemplate[]>([]);

  // Pack selection & Inventory state
  const [batteries, setBatteries] = useState<BatteryUnit[]>([]);
  const [batteryPage, setBatteryPage] = useState(0);
  const [hasMoreBatteries, setHasMoreBatteries] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [racks, setRacks] = useState<RackUnit[]>([]);
  const [editingRack, setEditingRack] = useState<RackUnit | null>(null);
  const [existingRackPackIds, setExistingRackPackIds] = useState<string[]>([]);
  const [replacementSlotIndex, setReplacementSlotIndex] = useState<number | null>(null);
  const [replacementBatteryId, setReplacementBatteryId] = useState<string | null>(null);
  const [location, setLocation] = useState('RACK_ASSEMBLY');
  const [destination, setDestination] = useState('');
  const [reference, setReference] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [qrRack, setQrRack] = useState<RackUnit | null>(null);
  const [physicalQc, setPhysicalQc] = useState(false);
  const [voltageQc, setVoltageQc] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [batterySearch, setBatterySearch] = useState('');
  const [draggedSlotIndex, setDraggedSlotIndex] = useState<number | null>(null);
  const batteryPageRequestRef = useRef(false);
  const batteryLoadVersionRef = useRef(0);
  const batterySearchInitializedRef = useRef(false);
  const assemblyInFlightRef = useRef(false);

  // QC Test & Report Questions State
  const [includeFatReport, setIncludeFatReport] = useState(false);
  const [testReportPdf, setTestReportPdf] = useState<{ name: string; size: string; dataUrl?: string } | null>(null);
  const [packSocs, setPackSocs] = useState<Record<number, string>>({});
  const [packVoltages, setPackVoltages] = useState<Record<number, string>>({});
  const [batteryVoltage, setBatteryVoltage] = useState('');
  const [peakCurrent, setPeakCurrent] = useState('');
  const [cycle1Charged, setCycle1Charged] = useState('');
  const [cycle1Discharged, setCycle1Discharged] = useState('');
  const [cycle2Charged, setCycle2Charged] = useState('');
  const [cycle2Discharged, setCycle2Discharged] = useState('');
  const [solisBmsComm, setSolisBmsComm] = useState<'Stable' | 'Fault observed'>('Stable');

  // Pack specs based on voltage tier
  const packKwh = selectedVoltage === 'LV' ? 5.0 : 7.5;
  const maxSlots = selectedShell?.maxSlots || 5;
  const currentActualKwh = Number((selected.length * packKwh).toFixed(1));
  const isCabinet = selectedShell?.shellType === 'CABINET';
  const newPacksSelected = editingRack
    ? selected.filter(id => !existingRackPackIds.includes(id))
    : selected;
  const desiredPackIds = editingRack && replacementSlotIndex !== null && replacementBatteryId
    ? selected.map((id, index) => index === replacementSlotIndex ? replacementBatteryId : id)
    : selected;
  const hasRackEditChanges = Boolean(editingRack && (
    desiredPackIds.length !== existingRackPackIds.length
    || desiredPackIds.some((id, index) => id !== existingRackPackIds[index])
  ));

  const loadData = async (page = 0, silent = false) => {
    const loadVersion = ++batteryLoadVersionRef.current;
    batteryPageRequestRef.current = true;
    if (!silent) setLoading(true);
    try {
      const pageSize = 1000;
      const [allBatteries, allRacks, shells] = await Promise.all([
        api.getBatterySummaries({ limit: pageSize, offset: page * pageSize }),
        api.getRacks(),
        api.getRackShellTemplates(Boolean(rackAssemblyEditId)),
      ]);

      const targetRack = rackAssemblyEditId ? allRacks.find(rack => rack.id === rackAssemblyEditId) || null : null;
      if (rackAssemblyEditId && !targetRack) {
        setRackAssemblyEditId(null);
        setEditingRack(null);
        addNotification('error', 'Rack Not Found', 'The selected rack could not be loaded for editing.');
      }
      const existingPackRows = targetRack?.batteryIds?.length
        ? await api.getBatterySummariesByIds(targetRack.batteryIds)
        : [];
      const assignedBatteryIds = new Set(allRacks
        .filter(rack => rack.id !== targetRack?.id)
        .flatMap(rack => rack.batteryIds || []));
      const availableBatteries = allBatteries.filter(item => (
        (['RELEASED', 'FINISHED', 'WAREHOUSE'].includes(String(item.status || '').toUpperCase())
          || ['RELEASED', 'FINISHED', 'WAREHOUSE'].includes(String(item.lifecycleStatus || '').toUpperCase()))
        && !assignedBatteryIds.has(item.id)
      )) as BatteryUnit[];

      if (page === 0 && targetRack) {
        const continuingEdit = editingRack?.id === targetRack.id;
        if (!continuingEdit) {
          setPhysicalQc(false);
          setVoltageQc(false);
          setReplacementSlotIndex(null);
          setReplacementBatteryId(null);
        }
        const additions = continuingEdit ? selected.filter(id => !existingRackPackIds.includes(id)) : [];
        const selectedIds = Array.from(new Set([...(targetRack.batteryIds || []), ...additions]));
        const selectedRows = batteries.filter(item => selectedIds.includes(item.id));
        const rowsById = new Map<string, any>();
        existingPackRows.forEach(item => rowsById.set(item.id, item));
        selectedRows.forEach(item => rowsById.set(item.id, item));
        availableBatteries.forEach(item => rowsById.set(item.id, item));
        setBatteries(Array.from(rowsById.values()));
        setSelected(selectedIds);
        setExistingRackPackIds(targetRack.batteryIds || []);
        setEditingRack(targetRack);
        setSelectedVoltage(targetRack.voltageType || 'LV');
        const matchingShell = shells.find(shell => shell.id === targetRack.shellTemplateId)
          || shells.find(shell => shell.shellType === targetRack.shellType && shell.voltageType === targetRack.voltageType && shell.maxSlots === targetRack.maxPackCapacity);
        setSelectedShell(matchingShell || {
          id: targetRack.shellTemplateId || `edit-${targetRack.id}`,
          name: `${targetRack.maxPackCapacity || 5}-slot ${targetRack.voltageType || 'LV'} ${targetRack.shellType || 'RACK'}`,
          shellCode: targetRack.rackTemplateCode,
          shellType: targetRack.shellType || 'RACK',
          voltageType: targetRack.voltageType || 'LV',
          maxSlots: targetRack.maxPackCapacity || 5,
          nominalCapacityKwh: targetRack.actualCapacityKwh || 25,
          active: false,
          availableQuantity: 0,
        });
        setLocation(targetRack.location || 'RACK_ASSEMBLY');
        setStep(3);
      } else {
        setBatteries(current => {
          if (page === 0) {
            const selectedIds = new Set(selected);
            const selectedRows = current.filter(item => selectedIds.has(item.id));
            const rowsById = new Map(selectedRows.map(item => [item.id, item]));
            availableBatteries.forEach(item => rowsById.set(item.id, item));
            return Array.from(rowsById.values());
          }
          const seenIds = new Set(current.map(item => item.id));
          return [...current, ...availableBatteries.filter(item => !seenIds.has(item.id))];
        });
        if (page === 0) {
          setEditingRack(null);
          setExistingRackPackIds([]);
          setReplacementSlotIndex(null);
          setReplacementBatteryId(null);
          setStep(1);
          setSelectedShell(null);
          setSelected(current => current.filter(id => !assignedBatteryIds.has(id)));
        }
      }
      if (loadVersion !== batteryLoadVersionRef.current) return;
      setBatteryPage(page);
      setHasMoreBatteries(allBatteries.length === pageSize);
      setRacks(allRacks);
      setShellTemplates(shells);
    } catch (error: any) {
      if (loadVersion === batteryLoadVersionRef.current) addNotification('error', 'Rack Load Failed', error.message || 'Could not load rack data.');
    } finally {
      if (loadVersion === batteryLoadVersionRef.current) batteryPageRequestRef.current = false;
      if (!silent && loadVersion === batteryLoadVersionRef.current) setLoading(false);
    }
  };

  useEffect(() => { void loadData(); }, [refreshKey, rackAssemblyEditId]);

  // Filter shells by voltage tier
  const availableShells = shellTemplates.filter(s => s.voltageType === selectedVoltage);

  // Filter released battery packs by compatibility with voltage tier
  const compatibleBatteries = batteries.filter(item => {
    const cap = Number((item as any).capacityKwh ?? (item as any).capacity_kwh ?? (item as any).capacity ?? 0);
    const prodName = String(item.productName || (item as any).batteryName || '').toLowerCase();
    const packCode = String(item.packTemplateCode || '').toUpperCase();

    if (selectedVoltage === 'LV') {
      if (packCode === 'PACK_5KWH') return true;
      if (packCode === 'PACK_7_5KWH') return false;
      if (cap > 0) return cap < 7.0;
      return !prodName.includes('7.5') && !prodName.includes('75');
    } else {
      if (packCode === 'PACK_7_5KWH') return true;
      if (packCode === 'PACK_5KWH') return false;
      if (cap > 0) return cap >= 7.0;
      return prodName.includes('7.5') || prodName.includes('75');
    }
  });

  const filteredBatteries = compatibleBatteries.filter(item => {
    if (editingRack && existingRackPackIds.includes(item.id)) return false;
    if (editingRack && replacementSlotIndex !== null && selected.includes(item.id)) return false;
    const query = batterySearch.trim().toLowerCase();
    if (!query) return true;
    const serial = String(item.serialNumber || '').toLowerCase();
    return serial.slice(-4) === query || serial.includes(query);
  });

  const handleVoltageSelect = (v: 'LV' | 'HV') => {
    setSelectedVoltage(v);
    setSelectedShell(null);
    setSelected([]);
    setStep(2);
  };

  const handleShellSelect = (shell: RackShellTemplate) => {
    if ((shell.availableQuantity || 0) < 1) {
      addNotification('warning', 'Shell Out of Stock', `${shell.name} has no factory shell stock available.`);
      return;
    }
    setSelectedShell(shell);
    setSelected([]);
    setPhysicalQc(false);
    setVoltageQc(false);
    setStep(3);
  };

  const toggleBattery = (id: string) => {
    if (editingRack && existingRackPackIds.includes(id)) {
      setSelected(current => current.filter(item => item !== id));
      if (replacementSlotIndex !== null && selected[replacementSlotIndex] === id) {
        setReplacementSlotIndex(null);
        setReplacementBatteryId(null);
      }
      return;
    }
    if (editingRack && replacementSlotIndex !== null) {
      if (selected.includes(id)) return;
      setReplacementBatteryId(current => current === id ? null : id);
      return;
    }
    setSelected(current => {
      if (current.includes(id)) {
        return current.filter(item => item !== id);
      }
      if (current.length < maxSlots) {
        return [...current, id];
      }
      return current;
    });
  };

  const movePackToSlot = (fromIndex: number, toIndex: number) => {
    if (replacementSlotIndex !== null || fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= selected.length || toIndex >= selected.length) return;
    setSelected(current => {
      const next = [...current];
      [next[fromIndex], next[toIndex]] = [next[toIndex], next[fromIndex]];
      return next;
    });
  };

  const loadMoreBatteries = () => {
    if (!loading && hasMoreBatteries) void loadData(batteryPage + 1);
  };

  const handleBatteryScan = async (barcode: string) => {
    const normalized = barcode.trim().toLowerCase().replace(/\s+/g, '');
    const payload = normalized.split('|')[0];
    const battery = compatibleBatteries.find(item => [item.id, item.serialNumber, item.qrCode]
      .filter(Boolean)
      .map(value => String(value).toLowerCase().replace(/\s+/g, ''))
      .some(value => value === normalized || value === payload || value.split('|')[0] === payload));

    if (!battery) {
      throw new Error(`Compatible ${selectedVoltage} pack with barcode '${barcode}' was not found in released inventory.`);
    }
    if (editingRack && replacementSlotIndex !== null) {
      if (selected.includes(battery.id)) throw new Error(`${battery.serialNumber} is already selected for this rack.`);
      setReplacementBatteryId(battery.id);
      setScannerOpen(false);
      addNotification('success', 'Replacement Pack Scanned', `${battery.serialNumber} selected for slot ${replacementSlotIndex + 1}.`);
      return;
    }
    if (selected.includes(battery.id)) {
      throw new Error(`${battery.serialNumber} is already selected for this rack.`);
    }
    if (selected.length >= maxSlots) {
      throw new Error(`This shell accepts at most ${maxSlots} packs.`);
    }

    setSelected(current => [...current, battery.id]);
    setScannerOpen(false);
    addNotification('success', 'Battery Scanned', `${battery.serialNumber} assigned to slot ${selected.length + 1}.`);
  };

  const assemble = async () => {
    if (!hasPermission('rack_assembly.view')) {
      addNotification('error', 'Permission denied', 'You do not have permission to modify racks.');
      return;
    }
    if (assemblyInFlightRef.current || selected.length < 1 || selected.length > maxSlots || !physicalQc || !voltageQc || !selectedShell) return;
    if (editingRack && replacementSlotIndex !== null && !replacementBatteryId) return;
    if (editingRack && replacementSlotIndex === null && !hasRackEditChanges) return;
    if (!editingRack && (selectedShell.availableQuantity || 0) < 1) return;
    if (editingRack) {
      const removedIds = existingRackPackIds.filter(id => !desiredPackIds.includes(id));
      const removedNames = removedIds.map(id => batteries.find(item => item.id === id)?.serialNumber || id).join(', ');
      const confirmText = removedIds.length
        ? `Save these rack changes? Removed pack(s) ${removedNames} will return to IN_STOCK.`
        : 'Save the pack layout changes?';
      if (!await confirmAction('Save rack changes?', confirmText, 'Save')) return;
    }
    assemblyInFlightRef.current = true;
    setSaving(true);
    try {
      if (editingRack) {
        const result = await api.saveRackPackLayout(editingRack.id, desiredPackIds, location.trim());
        const updatedIds = Array.isArray(result.batteryIds) ? result.batteryIds : desiredPackIds;
        const updatedCount = Number(result.installedPackCount ?? updatedIds.length);
        const updatedCapacity = Number(result.actualCapacityKwh ?? (updatedCount * packKwh));
        setSelected(updatedIds);
        setExistingRackPackIds(updatedIds);
        setEditingRack(current => current ? {
          ...current,
          batteryIds: updatedIds,
          location: result.location || location.trim(),
          installedPackCount: updatedCount,
          actualCapacityKwh: updatedCapacity,
          rackTemplateCode: result.rackTemplateCode || current.rackTemplateCode,
        } : current);
        setLocation(result.location || location.trim());
        setReplacementSlotIndex(null);
        setReplacementBatteryId(null);
        setPhysicalQc(false);
        setVoltageQc(false);
        const removedSerials = Array.isArray(result.removedBatterySerials) ? result.removedBatterySerials.join(', ') : '';
        addNotification('success', 'Rack Updated', `${editingRack.serialNumber} now has ${updatedCount} packs (${updatedCapacity} kWh) at ${result.location || location.trim()}.${removedSerials ? ` Removed packs returned to IN_STOCK: ${removedSerials}.` : ''}`);
        triggerRefresh();
        return;
      }

      const templateCode = `${selectedShell.shellType}_${currentActualKwh}KWH`;
      const result = await api.assembleRack({
        templateCode,
        batteryIds: selected,
        location,
        shellTemplateId: selectedShell.id,
        inspectionData: includeFatReport ? {
          packSocs,
          packVoltages,
          packCurrents: Object.fromEntries(
            selected.map((_, i) => [
              i + 1,
              i === 0 ? peakCurrent : (packSocs[`curr_${i + 1}`] || '')
            ])
          ),
          cycle1ChargedKwh: cycle1Charged ? Number(cycle1Charged) : null,
          cycle1DischargedKwh: cycle1Discharged ? Number(cycle1Discharged) : null,
          cycle2ChargedKwh: cycle2Charged ? Number(cycle2Charged) : null,
          cycle2DischargedKwh: cycle2Discharged ? Number(cycle2Discharged) : null,
          solisBmsComm,
          pdfFileName: testReportPdf?.name || null,
          pdfFileSize: testReportPdf?.size || null,
          pdfDataUrl: testReportPdf?.dataUrl || null,
        } : null,
      });

      setQrRack(result);

      addNotification(
        'success',
        'Rack/Cabinet Assembled',
        `${result.serialNumber} (${currentActualKwh} kWh) assembled with ${selected.length} packs.`
      );

      setSelected([]);
      setSelectedShell(null);
      setIncludeFatReport(false);
      setTestReportPdf(null);
      setPackSocs({});
      setPackVoltages({});
      setBatteryVoltage('');
      setPeakCurrent('');
      setCycle1Charged('');
      setCycle1Discharged('');
      setCycle2Charged('');
      setCycle2Discharged('');
      setSolisBmsComm('Stable');
      setStep(1);
      triggerRefresh();
    } catch (error: any) {
      addNotification('error', 'Assembly Failed', error.message || 'Could not assemble rack.');
    } finally {
      assemblyInFlightRef.current = false;
      setSaving(false);
    }
  };

  const exitRackEdit = () => {
    setRackAssemblyEditId(null);
    setEditingRack(null);
    setExistingRackPackIds([]);
    setReplacementSlotIndex(null);
    setReplacementBatteryId(null);
    setSelected([]);
    setSelectedShell(null);
    setPhysicalQc(false);
    setVoltageQc(false);
    setStep(1);
  };

  const sell = async (rack: RackUnit) => {
    if (!hasPermission('rack_assembly.view')) {
      addNotification('error', 'Permission denied', 'You do not have permission to sell racks.');
      return;
    }
    if (!destination.trim() || !reference.trim()) return;
    setSaving(true);
    try {
      await api.sellRack(rack.id, destination.trim(), reference.trim());
      addNotification('success', 'Rack Sold', `${rack.serialNumber} was marked SOLD.`);
      setDestination('');
      setReference('');
      triggerRefresh();
    } catch (error: any) {
      addNotification('error', 'Sale Failed', error.message || 'Could not sell rack.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rack-assembly-page flex-1 overflow-y-auto bg-slate-50 p-4 md:p-8">
      <div className="mx-auto max-w-7xl space-y-6">

        {/* Wizard Header Bar */}
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-emerald-50 rounded-xl border border-emerald-200 text-emerald-700">
              <PackageCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Rack & Cabinet Assembly Studio</h1>
              <p className="text-xs text-slate-500">
                {editingRack
                  ? `Adding packs to ${editingRack.serialNumber}; its rack identity, shell, and existing packs will be preserved.`
                  : 'Configure LV/HV voltage tiers, select imported shell bodies, and install flexible battery packs'}
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            {editingRack && (
              <button type="button" onClick={exitRackEdit} className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
                Exit rack edit
              </button>
            )}
            <button
              onClick={() => setActiveView('rack-shells')}
              className="flex items-center space-x-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-xs transition-colors"
            >
              <Boxes className="w-3.5 h-3.5 text-slate-500" />
              <span>Manage Shell Bodies</span>
            </button>
            <button
              onClick={() => void loadData()}
              className="flex items-center space-x-1 px-3 py-1.5 border border-slate-200 text-slate-600 hover:bg-slate-50 rounded-xl text-xs font-semibold"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* 3-Step Breadcrumb Progress Indicator */}
        <div className="grid grid-cols-3 gap-2 bg-white p-2 rounded-2xl border border-slate-200 shadow-xs">
          <button
            onClick={() => { if (editingRack) return; setStep(1); setSelectedShell(null); setSelected([]); }}
            disabled={Boolean(editingRack)}
            className={`flex items-center justify-center space-x-2 py-2 px-3 rounded-xl text-xs font-bold transition-all ${editingRack ? 'cursor-not-allowed opacity-50' : ''} ${
              step === 1
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black ${
              step === 1 ? 'bg-white text-emerald-700' : 'bg-slate-200 text-slate-700'
            }`}>
              1
            </span>
            <span>1. Voltage Tier ({selectedVoltage})</span>
          </button>

          <button
            onClick={() => { if (!editingRack && step === 3) { setStep(2); setSelected([]); } }}
            disabled={step < 2 || Boolean(editingRack)}
            className={`flex items-center justify-center space-x-2 py-2 px-3 rounded-xl text-xs font-bold transition-all ${editingRack ? 'cursor-not-allowed opacity-50' : ''} ${
              step === 2
                ? 'bg-emerald-600 text-white shadow-xs'
                : step > 2
                ? 'text-slate-900 hover:bg-slate-100'
                : 'text-slate-400 opacity-60 cursor-not-allowed'
            }`}
          >
            <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black ${
              step === 2 ? 'bg-white text-emerald-700' : step > 2 ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-500'
            }`}>
              2
            </span>
            <span>2. Shell Body {selectedShell ? `(${selectedShell.name.slice(0, 15)}...)` : ''}</span>
          </button>

          <div
            className={`flex items-center justify-center space-x-2 py-2 px-3 rounded-xl text-xs font-bold transition-all ${
              step === 3
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-400 opacity-60'
            }`}
          >
            <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black ${
              step === 3 ? 'bg-white text-emerald-700' : 'bg-slate-200 text-slate-500'
            }`}>
              3
            </span>
            <span>3. Dynamic Pack Builder ({selected.length} Packs)</span>
          </div>
        </div>

        {/* STEP 1: SELECT VOLTAGE TIER */}
        {step === 1 && (
          <div className="bg-white p-8 rounded-2xl border border-slate-200 shadow-sm max-w-3xl mx-auto">
            <div className="text-center mb-8">
              <span className="text-[10px] font-black uppercase tracking-widest text-emerald-600 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200">
                Step 1 of 3
              </span>
              <h2 className="text-2xl font-black text-slate-900 mt-3">Select System Voltage Tier</h2>
              <p className="text-sm text-slate-500 max-w-md mx-auto mt-1">
                Choose the electrical architecture for this assembly. LV uses 5 kWh packs, while HV uses 7.5 kWh packs.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              {/* LV Tier */}
              <button
                type="button"
                onClick={() => handleVoltageSelect('LV')}
                className="p-6 rounded-2xl border-2 border-slate-200 hover:border-emerald-500 bg-gradient-to-b from-white to-slate-50/50 hover:to-emerald-50/20 text-left transition-all group flex flex-col justify-between shadow-xs hover:shadow-md"
              >
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200 text-emerald-700 group-hover:scale-105 transition-transform">
                      <Zap className="w-6 h-6" />
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-100 text-emerald-800">
                      5.0 kWh Packs
                    </span>
                  </div>
                  <h3 className="text-lg font-black text-slate-900 group-hover:text-emerald-700 transition-colors">
                    Low Voltage (LV)
                  </h3>
                  <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                    Designed for residential and light-commercial systems. Compatible exclusively with <strong>5 kWh</strong> battery pack modules.
                  </p>
                </div>

                <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-emerald-700">
                  <span>Select LV Architecture</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                </div>
              </button>

              {/* HV Tier */}
              <button
                type="button"
                onClick={() => handleVoltageSelect('HV')}
                className="p-6 rounded-2xl border-2 border-slate-200 hover:border-emerald-500 bg-gradient-to-b from-white to-slate-50/50 hover:to-emerald-50/20 text-left transition-all group flex flex-col justify-between shadow-xs hover:shadow-md"
              >
                <div>
                  <div className="flex items-center justify-between mb-4">
                    <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-amber-700 group-hover:scale-105 transition-transform">
                      <Zap className="w-6 h-6" />
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800">
                      7.5 kWh Packs
                    </span>
                  </div>
                  <h3 className="text-lg font-black text-slate-900 group-hover:text-emerald-700 transition-colors">
                    High Voltage (HV)
                  </h3>
                  <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                    Designed for industrial, commercial, and high-capacity storage. Compatible exclusively with <strong>7.5 kWh</strong> battery pack modules.
                  </p>
                </div>

                <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-emerald-700">
                  <span>Select HV Architecture</span>
                  <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                </div>
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: SELECT SHELL BODY TEMPLATE */}
        {step === 2 && (
          <div className="bg-white p-8 rounded-2xl border border-slate-200 shadow-sm max-w-5xl mx-auto">
            <div className="flex items-center justify-between mb-6">
              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-emerald-600 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200">
                  Step 2 of 3 · {selectedVoltage} Tier
                </span>
                <h2 className="text-2xl font-black text-slate-900 mt-2">Select Imported Outer Shell Body</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Choose an imported open rack frame or enclosed cabinet enclosure configured for {selectedVoltage} ({packKwh} kWh packs).
                </p>
              </div>

              <button
                onClick={() => setStep(1)}
                className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Change Voltage</span>
              </button>
            </div>

            {availableShells.length === 0 ? (
              <div className="p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-300">
                <Boxes className="w-10 h-10 mx-auto text-slate-400 mb-2" />
                <p className="text-sm font-bold text-slate-700">No {selectedVoltage} shell templates found.</p>
                <p className="text-xs text-slate-500 mt-1">
                  Create a new shell template in the Shell Configurator.
                </p>
                <button
                  onClick={() => setActiveView('rack-shells')}
                  className="mt-4 px-4 py-2 bg-emerald-600 text-white text-xs font-bold rounded-xl"
                >
                  Configure Shell Templates
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {availableShells.map(shell => {
                  const isCab = shell.shellType === 'CABINET';
                  const outOfStock = (shell.availableQuantity || 0) < 1;

                  return (
                    <button
                      key={shell.id}
                      type="button"
                      onClick={() => handleShellSelect(shell)}
                      disabled={outOfStock}
                      className={`p-5 rounded-2xl border-2 text-left transition-all group flex flex-col justify-between shadow-xs ${outOfStock ? 'border-slate-200 bg-slate-50 opacity-65 cursor-not-allowed' : 'border-slate-200 hover:border-emerald-500 bg-white hover:bg-emerald-50/20 hover:shadow-md'}`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2 mb-3">
                          <div className={`p-2.5 rounded-xl border ${
                            isCab ? 'bg-blue-50 border-blue-200 text-blue-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                          }`}>
                            {isCab ? <Server className="w-5 h-5" /> : <Layers className="w-5 h-5" />}
                          </div>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            isCab ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-700'
                          }`}>
                            {shell.shellType}
                          </span>
                        </div>

                        <h3 className="font-bold text-slate-900 text-base group-hover:text-emerald-700 transition-colors">
                          {shell.name}
                        </h3>
                        <p className="text-xs font-mono text-slate-400 mt-0.5">{shell.shellCode}</p>

                        {shell.description && (
                          <p className="text-xs text-slate-500 mt-2 line-clamp-2">{shell.description}</p>
                        )}

                        <div className="mt-4 grid grid-cols-2 gap-2 p-2.5 bg-slate-50 rounded-xl text-center">
                          <div>
                            <p className="text-[10px] font-bold text-slate-400 uppercase">Max Slots</p>
                            <p className="text-sm font-black text-slate-900">{shell.maxSlots} Packs</p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold text-slate-400 uppercase">Max Rating</p>
                            <p className="text-sm font-black text-emerald-700">{shell.nominalCapacityKwh} kWh</p>
                          </div>
                        </div>
                        <div className={`mt-2 rounded-lg px-3 py-2 text-center text-xs font-black ${outOfStock ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'}`}>
                          {shell.availableQuantity || 0} shell{(shell.availableQuantity || 0) === 1 ? '' : 's'} available
                        </div>
                      </div>

                      <div className="mt-5 pt-3 border-t border-slate-100 flex items-center justify-between text-xs font-bold text-emerald-700">
                        <span>{outOfStock ? 'Out of Stock' : 'Select this Shell Body'}</span>
                        <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* STEP 3: FLEXIBLE 2D PACK BUILDER */}
        {step === 3 && selectedShell && (
          <div className="space-y-6">
            {/* Shell & Dynamic Spec Header */}
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-6">
              <div className="flex items-start space-x-3">
                <div className={`p-3 rounded-xl border mt-0.5 ${
                  isCabinet ? 'bg-blue-50 border-blue-200 text-blue-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                }`}>
                  {isCabinet ? <Server className="w-6 h-6" /> : <Layers className="w-6 h-6" />}
                </div>
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="text-[10px] font-black uppercase tracking-wider bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full">
                      {selectedVoltage} Tier ({packKwh} kWh Packs)
                    </span>
                    <span className="text-[10px] font-bold bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full">
                      {selectedShell.shellType}
                    </span>
                  </div>
                  <h2 className="text-xl font-bold text-slate-900 mt-1">{selectedShell.name}</h2>
                  <p className="text-xs text-slate-500">
                    Physical Shell Capacity: Up to <strong>{maxSlots}</strong> slots · Prefix:{' '}
                    <strong className="font-mono text-slate-800">{isCabinet ? 'P2G-CAB-' : 'P2G-RACK-'}</strong>
                  </p>
                </div>
              </div>

              {/* Dynamic Live Capacity Badge */}
              <div className="flex flex-wrap items-center gap-4">
                <div className="bg-emerald-50/80 border border-emerald-200 px-5 py-3 rounded-2xl text-center">
                  <p className="text-[10px] font-bold text-emerald-700 uppercase tracking-wider">
                    Calculated Live Capacity
                  </p>
                  <p className="text-2xl font-black text-emerald-900">
                    {currentActualKwh} <span className="text-sm font-bold text-emerald-700">kWh</span>
                  </p>
                  <p className="text-[11px] font-mono text-emerald-700 mt-0.5">
                    {selected.length} / {maxSlots} packs × {packKwh} kWh
                  </p>
                </div>

                <div className="flex flex-col gap-2">
                {editingRack ? (
                    <div className="flex flex-col gap-1">
                      <span className="text-[10px] font-mono font-bold text-slate-600">{editingRack.serialNumber}</span>
                      <span className="text-[10px] font-bold uppercase text-slate-500">Rack Location</span>
                      <input
                        value={location}
                        readOnly
                        aria-label="Rack location"
                        placeholder="Warehouse or location"
                        className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold focus:outline-hidden focus:border-emerald-600"
                      />
                    </div>
                  ) : (
                    <>
                      <input
                        value={location}
                        onChange={e => setLocation(e.target.value)}
                        placeholder="Assembly Location"
                        className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold focus:outline-hidden focus:border-emerald-600"
                      />
                      <button
                        onClick={() => { setStep(2); setSelected([]); }}
                        className="flex items-center space-x-1.5 px-3 py-1.5 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Change Shell</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* 2D Physical Layout Slot Matrix */}
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600">Physical Slots</p>
                  <h3 className="text-base font-bold text-slate-900">Installed Battery Pack Modules</h3>
                  <p className="text-xs text-slate-500">
                    Minimum 1 pack required. Drag a pack onto another filled slot to change its position.
                  </p>
                </div>

                <div className="flex items-center space-x-3">
                  <span className={`px-3 py-1.5 rounded-xl text-xs font-black ${
                    selected.length > 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500'
                  }`}>
                    {selected.length} of {maxSlots} Slots Filled
                  </span>
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    disabled={replacementSlotIndex === null && selected.length >= maxSlots}
                    className="flex items-center space-x-2 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors disabled:opacity-50"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span>Scan Pack Barcode</span>
                  </button>
                </div>
              </div>

              {/* Slot Grid Representation */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 p-5 bg-slate-50 rounded-2xl border border-slate-200 mb-6">
                {Array.from({ length: maxSlots }).map((_, slotIdx) => {
                  const assignedBatteryId = selected[slotIdx];
                  const assignedBattery = assignedBatteryId ? batteries.find(b => b.id === assignedBatteryId) : null;
                  const replacementCandidate = replacementSlotIndex === slotIdx && replacementBatteryId
                    ? batteries.find(b => b.id === replacementBatteryId)
                    : null;

                  return (
                    <div
                      key={slotIdx}
                      draggable={Boolean(editingRack && assignedBattery && replacementSlotIndex === null)}
                      onDragStart={() => setDraggedSlotIndex(slotIdx)}
                      onDragOver={event => { if (draggedSlotIndex !== null) event.preventDefault(); }}
                      onDrop={event => {
                        event.preventDefault();
                        if (draggedSlotIndex !== null) movePackToSlot(draggedSlotIndex, slotIdx);
                        setDraggedSlotIndex(null);
                      }}
                      onDragEnd={() => setDraggedSlotIndex(null)}
                      className={`p-4 rounded-xl border text-left transition-all ${
                        assignedBattery
                          ? `bg-white border-emerald-500 shadow-xs ${editingRack ? 'cursor-grab active:cursor-grabbing' : ''}`
                          : 'bg-slate-100/60 border-dashed border-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                          Slot #{slotIdx + 1}
                        </span>
                        {assignedBattery ? (
                          <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                            {packKwh} kWh
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold text-slate-400">Empty</span>
                        )}
                      </div>

                      {assignedBattery ? (
                        <div>
                          <p className="font-mono text-xs font-black text-slate-900 break-all">
                            {assignedBattery.serialNumber}
                          </p>
                          <p className="text-[10px] text-slate-500 truncate mt-0.5">
                            {assignedBattery.productName || 'Released Pack'}
                          </p>
                          {replacementCandidate && (
                            <p className="mt-2 rounded-md bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-800">
                              Replace with {replacementCandidate.serialNumber}
                            </p>
                          )}
                          {editingRack && existingRackPackIds.includes(assignedBattery.id) && replacementSlotIndex === slotIdx ? (
                            <button type="button" onClick={() => { setReplacementSlotIndex(null); setReplacementBatteryId(null); }} className="mt-2 text-[10px] font-bold text-slate-600 underline">Cancel replacement</button>
                          ) : (
                            <div className="mt-2 flex items-center gap-3">
                              {editingRack && existingRackPackIds.includes(assignedBattery.id) && (
                                <button type="button" onClick={() => {
                                  if (hasRackEditChanges) {
                                    addNotification('warning', 'Save Rack Changes First', 'Save your current pack or location changes before starting a replacement.');
                                    return;
                                  }
                                  setReplacementSlotIndex(slotIdx);
                                  setReplacementBatteryId(null);
                                }} className="text-[10px] font-bold text-amber-700 underline">Replace pack</button>
                              )}
                              <button
                                type="button"
                                onClick={() => toggleBattery(assignedBattery.id)}
                                disabled={replacementSlotIndex !== null}
                                className="text-[10px] font-bold text-red-600 hover:text-red-700 underline"
                              >
                                Remove
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-400 italic py-2">
                          Click available pack below or scan barcode
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Pack Search & Selector */}
              <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h4 className="text-xs font-bold text-slate-700 uppercase">Available Released Packs ({filteredBatteries.length})</h4>
                  <p className="text-[11px] text-slate-500">
                    {replacementSlotIndex !== null
                      ? `Choose a compatible ${packKwh} kWh pack to replace Slot #${replacementSlotIndex + 1}.`
                      : `Only compatible ${packKwh} kWh released packs are shown`}
                  </p>
                </div>

                <input
                  type="text"
                  value={batterySearch}
                  onChange={e => setBatterySearch(e.target.value.replace(/\D/g, '').slice(-4))}
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="Filter by last 4 digits..."
                  className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono w-48 focus:outline-hidden focus:border-emerald-600"
                />
              </div>

              {loading && batteries.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">Loading released pack inventory...</p>
              ) : filteredBatteries.length === 0 ? (
                <div className="p-8 text-center bg-slate-50 rounded-xl border border-dashed border-slate-300">
                  <p className="text-xs font-semibold text-slate-600">No compatible {packKwh} kWh released packs available.</p>
                  <p className="text-[11px] text-slate-400 mt-1">Produce or release more packs in pack production flow.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3 max-h-72 overflow-y-auto p-1 custom-scrollbar">
                  {filteredBatteries.map(item => {
                    const isReplacementSelected = replacementBatteryId === item.id;
                    const isSelected = selected.includes(item.id) || isReplacementSelected;
                    const slotIndex = isReplacementSelected
                      ? (replacementSlotIndex ?? 0) + 1
                      : selected.includes(item.id) ? selected.indexOf(item.id) + 1 : null;

                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => toggleBattery(item.id)}
                        disabled={replacementSlotIndex === null && !isSelected && selected.length >= maxSlots}
                        className={`p-3 rounded-xl border text-left transition-all ${
                          isSelected
                            ? isReplacementSelected
                              ? 'bg-amber-50 border-amber-500 ring-2 ring-amber-200'
                              : 'bg-emerald-50/70 border-emerald-500 ring-2 ring-emerald-200'
                            : replacementSlotIndex === null && selected.length >= maxSlots
                            ? 'bg-slate-50 border-slate-200 opacity-40 cursor-not-allowed'
                            : 'bg-white border-slate-200 hover:border-emerald-300'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-[9px] font-black uppercase tracking-wider text-emerald-800">
                            {isReplacementSelected ? `Replace Slot #${slotIndex}` : isSelected ? `Slot #${slotIndex}` : replacementSlotIndex !== null ? 'Choose Replacement' : 'Available'}
                          </span>
                          <span className="text-[9px] font-bold text-slate-400">{packKwh} kWh</span>
                        </div>
                        <p className="font-mono text-xs font-bold text-slate-900 truncate">
                          {item.serialNumber}
                        </p>
                        <p className="text-[10px] text-slate-500 truncate mt-0.5">
                          {item.productName || (item as any).batteryName || 'Released'}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}

              {hasMoreBatteries && (
                <div className="mt-3 text-center">
                  <button
                    type="button"
                    onClick={loadMoreBatteries}
                    className="px-3 py-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 rounded-lg transition-colors"
                  >
                    Load More Battery Packs
                  </button>
                </div>
              )}

              {/* Quality Control Checklists */}
              <div className="mt-6 pt-5 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-center space-x-3 p-3 bg-slate-50 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-100/70 transition-colors">
                  <input
                    type="checkbox"
                    checked={physicalQc}
                    onChange={e => setPhysicalQc(e.target.checked)}
                    className="w-4 h-4 text-emerald-600 rounded focus:ring-emerald-500"
                  />
                  <span className="text-xs font-bold text-slate-800">
                    Physical Shell & Mechanical Torquing Verified
                  </span>
                </label>

                <label className="flex items-center space-x-3 p-3 bg-slate-50 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-100/70 transition-colors">
                  <input
                    type="checkbox"
                    checked={voltageQc}
                    onChange={e => setVoltageQc(e.target.checked)}
                    className="w-4 h-4 text-emerald-600 rounded focus:ring-emerald-500"
                  />
                  <span className="text-xs font-bold text-slate-800">
                    High-Voltage / Low-Voltage Polarity & QC Verified
                  </span>
                </label>
              </div>

              {/* Optional FAT / Final Test Verification Checkbox */}
              {editingRack ? (
                <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                  Existing inspection reports are preserved when packs are added or replaced. Recheck and update the rack report after completing the pack changes.
                </div>
              ) : <>
              <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
                <label className="flex items-center justify-between cursor-pointer">
                  <div className="flex items-center space-x-3">
                    <div className={`p-2.5 rounded-xl transition-colors ${
                      includeFatReport ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'
                    }`}>
                      <FileCheck className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-xs font-bold text-slate-900">
                        Do you want to add FAT / Final Test Verification Report?
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Optional: tick to attach inspection PDF, record pack SOC, voltages, and Solis-BMS communication for this {isCabinet ? 'cabinet' : 'rack'}
                      </p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={includeFatReport}
                    onChange={(e) => setIncludeFatReport(e.target.checked)}
                    className="h-5 w-5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                  />
                </label>
              </div>

              {/* PDF Upload Section & QC Test Inspection - ONLY shown if includeFatReport is checked */}
              {includeFatReport && (
                <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50/60 p-5 space-y-5 animate-fade-in">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 pb-3">
                  <div>
                    <div className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-emerald-700 bg-emerald-100/60 px-2 py-0.5 rounded-full mb-1">
                      <FileCheck className="w-3 h-3" />
                      Final Test Verification
                    </div>
                    <h3 className="text-sm font-black text-slate-900">
                      Rack Inspection &amp; Test Report Upload
                    </h3>
                  </div>
                  <span className="text-[11px] font-medium text-slate-500">
                    PDF Report + Electrical &amp; Communication Measurements
                  </span>
                </div>

                {/* PDF Upload Area */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1.5">
                    Upload Test Report PDF (Optional / Recommended)
                  </label>
                  {testReportPdf ? (
                    <div className="flex items-center justify-between p-3.5 bg-white rounded-xl border border-emerald-300 shadow-xs">
                      <div className="flex items-center space-x-3 overflow-hidden">
                        <div className="w-9 h-9 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                          <FileText className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 truncate">{testReportPdf.name}</p>
                          <p className="text-[10px] text-slate-500 font-mono">{testReportPdf.size}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setTestReportPdf(null)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                        title="Remove PDF"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <label className="flex flex-col items-center justify-center p-6 border-2 border-dashed border-slate-300 hover:border-emerald-500 rounded-xl bg-white cursor-pointer transition-colors group">
                      <Upload className="w-6 h-6 text-slate-400 group-hover:text-emerald-600 mb-1.5 transition-colors" />
                      <span className="text-xs font-bold text-slate-700 group-hover:text-emerald-700">
                        Click to upload test report (.pdf)
                      </span>
                      <span className="text-[10px] text-slate-400 mt-0.5">
                        Accepts official factory calibration or test PDF up to 5MB
                      </span>
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        className="hidden"
                        onChange={e => {
                          const file = e.target.files?.[0];
                          if (file) {
                            if (file.size > 5 * 1024 * 1024) {
                              addNotification('error', 'File Too Large', 'Maximum allowed test report PDF size is 5MB.');
                              return;
                            }
                            const sizeInMb = (file.size / (1024 * 1024)).toFixed(2);
                            const reader = new FileReader();
                            reader.onload = () => {
                              setTestReportPdf({
                                name: file.name,
                                size: `${sizeInMb} MB`,
                                dataUrl: reader.result as string,
                              });
                            };
                            reader.readAsDataURL(file);
                          }
                        }}
                      />
                    </label>
                  )}
                </div>

                {/* Technical Verification Questions */}
                <div className="pt-2 space-y-4">
                  {/* Q1: Pack SOC (%) */}
                  <div>
                    <label className="block text-xs font-black text-slate-800 mb-2">
                      1. Pack SOC (%) — State of Charge
                    </label>
                    {selected.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 bg-white p-3 text-center text-xs text-slate-400">
                        Select at least 1 battery pack above to enter SOC values.
                      </div>
                    ) : (
                      <div className={`grid gap-2.5 ${
                        selected.length === 1 ? 'grid-cols-1 max-w-xs' :
                        selected.length === 2 ? 'grid-cols-1 sm:grid-cols-2' :
                        selected.length === 3 ? 'grid-cols-1 sm:grid-cols-3' :
                        selected.length === 4 ? 'grid-cols-2 sm:grid-cols-4' :
                        'grid-cols-2 sm:grid-cols-5'
                      }`}>
                        {Array.from({ length: selected.length }, (_, i) => i + 1).map(packNum => (
                          <div key={packNum} className="space-y-1">
                            <span className="text-[10px] font-bold text-slate-500 block uppercase tracking-wider">
                              Pack 0{packNum}
                            </span>
                            <div className="relative">
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="0.1"
                                placeholder="e.g. 52.5"
                                value={packSocs[packNum] || ''}
                                onChange={e => {
                                  const val = e.target.value;
                                  setPackSocs(prev => ({ ...prev, [packNum]: val }));
                                }}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono font-bold text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                              />
                              <span className="absolute right-2.5 top-1.5 text-[10px] font-bold text-slate-400">
                                %
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Q2: Battery voltage / Peak current (matches format of Q1 per attached pack count) */}
                  <div>
                    <label className="block text-xs font-black text-slate-800 mb-2">
                      2. Battery Voltage / Peak Current (V / A)
                    </label>
                    {selected.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-200 bg-white p-3 text-center text-xs text-slate-400">
                        Select at least 1 battery pack above to enter Voltage / Current values.
                      </div>
                    ) : (
                      <div className={`grid gap-2.5 ${
                        selected.length === 1 ? 'grid-cols-1 max-w-md' :
                        selected.length === 2 ? 'grid-cols-1 sm:grid-cols-2' :
                        selected.length === 3 ? 'grid-cols-1 sm:grid-cols-3' :
                        selected.length === 4 ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4' :
                        'grid-cols-1 sm:grid-cols-2 lg:grid-cols-5'
                      }`}>
                        {Array.from({ length: selected.length }, (_, i) => i + 1).map(packNum => (
                          <div key={packNum} className="p-2.5 rounded-xl border border-slate-200 bg-white space-y-2">
                            <span className="text-[10px] font-black text-emerald-700 block uppercase tracking-wider border-b border-slate-100 pb-1">
                              Pack 0{packNum}
                            </span>
                            <div>
                              <span className="text-[9px] font-bold text-slate-500 block uppercase">Voltage (V)</span>
                              <div className="relative mt-0.5">
                                <input
                                  type="number"
                                  step="0.01"
                                  placeholder="51.20"
                                  value={packVoltages[packNum] || ''}
                                  onChange={e => {
                                    const val = e.target.value;
                                    setPackVoltages(prev => ({ ...prev, [packNum]: val }));
                                  }}
                                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-mono font-bold text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                                />
                                <span className="absolute right-2 top-1 text-[9px] font-bold text-slate-400">V</span>
                              </div>
                            </div>
                            <div>
                              <span className="text-[9px] font-bold text-slate-500 block uppercase">Peak Current (A)</span>
                              <div className="relative mt-0.5">
                                <input
                                  type="number"
                                  step="0.1"
                                  placeholder="100.0"
                                  value={packNum === 1 ? peakCurrent : (packSocs[`curr_${packNum}`] || '')}
                                  onChange={e => {
                                    const val = e.target.value;
                                    if (packNum === 1) setPeakCurrent(val);
                                    setPackSocs(prev => ({ ...prev, [`curr_${packNum}`]: val }));
                                  }}
                                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-mono font-bold text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                                />
                                <span className="absolute right-2 top-1 text-[9px] font-bold text-slate-400">A</span>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Q3: Cycle 01 Energy (kWh) - Charging & Discharging */}
                  <div>
                    <label className="block text-xs font-black text-slate-800 mb-2">
                      3. Cycle 01 Energy (kWh)
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <span className="text-[10px] font-bold text-slate-500 block mb-1 uppercase tracking-wider">
                          Cycle 01 Charged (kWh)
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          placeholder="e.g. 25.10"
                          value={cycle1Charged}
                          onChange={e => setCycle1Charged(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono font-bold text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                        />
                      </div>
                      <div>
                        <span className="text-[10px] font-bold text-slate-500 block mb-1 uppercase tracking-wider">
                          Cycle 01 Discharged (kWh)
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          placeholder="e.g. 24.85"
                          value={cycle1Discharged}
                          onChange={e => setCycle1Discharged(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono font-bold text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Q4: Cycle 02 Energy (kWh) - Charging & Discharging */}
                  <div>
                    <label className="block text-xs font-black text-slate-800 mb-2">
                      4. Cycle 02 Energy (kWh)
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <span className="text-[10px] font-bold text-slate-500 block mb-1 uppercase tracking-wider">
                          Cycle 02 Charged (kWh)
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          placeholder="e.g. 25.05"
                          value={cycle2Charged}
                          onChange={e => setCycle2Charged(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono font-bold text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                        />
                      </div>
                      <div>
                        <span className="text-[10px] font-bold text-slate-500 block mb-1 uppercase tracking-wider">
                          Cycle 02 Discharged (kWh)
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          placeholder="e.g. 24.90"
                          value={cycle2Discharged}
                          onChange={e => setCycle2Discharged(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono font-bold text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Q5: Solis-BMS Communication Checkbox */}
                  <div>
                    <label className="block text-xs font-black text-slate-800 mb-2">
                      5. Solis-BMS Communication
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className={`flex items-center space-x-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                        solisBmsComm === 'Stable'
                          ? 'border-emerald-500 bg-emerald-50/60'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}>
                        <input
                          type="radio"
                          name="solisBmsComm"
                          value="Stable"
                          checked={solisBmsComm === 'Stable'}
                          onChange={() => setSolisBmsComm('Stable')}
                          className="w-4 h-4 text-emerald-600 focus:ring-emerald-500"
                        />
                        <div>
                          <p className="text-xs font-bold text-slate-900">Stable (Passed)</p>
                          <p className="text-[10px] text-slate-500">CAN / RS485 communication link active without frame errors</p>
                        </div>
                      </label>

                      <label className={`flex items-center space-x-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                        solisBmsComm === 'Fault observed'
                          ? 'border-amber-500 bg-amber-50/60'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}>
                        <input
                          type="radio"
                          name="solisBmsComm"
                          value="Fault observed"
                          checked={solisBmsComm === 'Fault observed'}
                          onChange={() => setSolisBmsComm('Fault observed')}
                          className="w-4 h-4 text-amber-600 focus:ring-amber-500"
                        />
                        <div>
                          <p className="text-xs font-bold text-slate-900">Fault observed</p>
                          <p className="text-[10px] text-slate-500">Communication timeouts, packet loss, or alarm detected</p>
                        </div>
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            )}
              </>}

              {/* Assembly Action Button */}
              <div className="mt-6">
                <button
                  type="button"
                  onClick={() => void assemble()}
                  disabled={saving || selected.length < 1 || selected.length > maxSlots || (editingRack ? (!hasRackEditChanges || !location.trim()) : false) || !physicalQc || !voltageQc}
                  className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-sm transition-colors shadow-sm disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center space-x-2"
                >
                  {saving ? (
                    <span>{editingRack ? 'Updating Rack...' : 'Assembling System...'}</span>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      <span>
                        {editingRack
                          ? `Save Rack Changes · ${desiredPackIds.length} Packs · ${currentActualKwh} kWh`
                          : `Assemble ${isCabinet ? 'Cabinet' : 'Rack'} (${currentActualKwh} kWh · ${selected.length} Packs)`}
                      </span>
                    </>
                  )}
                </button>
                {editingRack && replacementSlotIndex !== null && !replacementBatteryId ? (
                  <p className="text-center text-xs text-slate-400 mt-2">Select a replacement pack for Slot #{replacementSlotIndex + 1}.</p>
                ) : editingRack && !hasRackEditChanges ? (
                  <p className="text-center text-xs text-slate-400 mt-2">Add, remove, replace, or reorder packs to enable saving.</p>
                ) : !editingRack && selected.length === 0 && (
                  <p className="text-center text-xs text-slate-400 mt-2">
                    Please select at least 1 battery pack module to assemble.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* COMPLETED RACKS & CABINETS TABLE */}
        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="border-b border-slate-100 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600">Register & History</p>
              <h2 className="text-base font-black text-slate-900">Completed Racks & Cabinets ({racks.length})</h2>
            </div>
            <p className="text-xs text-slate-500">
              Shows all assembled systems with dynamic live capacity and shell specifications
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-black uppercase text-slate-500">
                <tr>
                  <th className="p-3">Serial Number</th>
                  <th className="p-3">Shell Type</th>
                  <th className="p-3">Voltage</th>
                  <th className="p-3">Capacity</th>
                  <th className="p-3">Packs Installed</th>
                  <th className="p-3">QR Code</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Sale Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {racks.map(rack => {
                  const serial = rack.serialNumber || (rack as any).serial_number || '';
                  const template = rack.rackTemplateCode || (rack as any).rack_template_code || '';
                  const serialCapMatch = String(serial).match(/(?:RACK|CAB)-(\d+(?:\.\d+)?)KWH/i);
                  const effectiveCap = Number(rack.actualCapacityKwh || (serialCapMatch ? parseFloat(serialCapMatch[1]) : 0));
                  const isCab = rack.shellType === 'CABINET' || String(template).includes('CAB') || String(serial).includes('CAB') || ['RACK_45KWH', 'RACK_60KWH', 'RACK_70KWH', 'RACK_75KWH'].includes(String(template));
                  const isHv = rack.voltageType === 'HV' || (isCab && (effectiveCap > 30 || (template && !String(template).includes('25KWH')))) || ['RACK_45KWH', 'RACK_60KWH', 'RACK_70KWH', 'RACK_75KWH'].includes(String(template));
                  const inferredMaxSlots = (effectiveCap >= 75)
                    ? 10
                    : (effectiveCap === 67.5 || effectiveCap === 52.5 || String(template).includes('70KWH'))
                    ? 9
                    : (effectiveCap === 60 || String(template).includes('60KWH'))
                    ? 8
                    : (effectiveCap === 45 || String(template).includes('45KWH'))
                    ? 6
                    : 5;
                  const installedPacks = rack.installedPackCount || rack.batteryIds?.length || rack.requiredPackCount || (effectiveCap > 0 ? Math.round(effectiveCap / (isCab || effectiveCap > 30 ? 7.5 : 5.0)) : 5);
                  const maxSlotsTotal = Math.max(installedPacks, Number(rack.maxPackCapacity || rack.requiredPackCount || inferredMaxSlots));
                  const capacityDisplay = effectiveCap > 0
                    ? `${effectiveCap} kWh`
                    : rack.rackTemplateCode === 'RACK_25KWH'
                    ? '25.0 kWh'
                    : rack.rackTemplateCode === 'RACK_45KWH'
                    ? '45.0 kWh'
                    : rack.rackTemplateCode === 'RACK_60KWH'
                    ? '60.0 kWh'
                    : rack.rackTemplateCode === 'RACK_70KWH'
                    ? '67.5 kWh'
                    : '25.0 kWh';

                  return (
                    <tr key={rack.id} className="hover:bg-slate-50/60 transition-colors">
                      <td className="p-3 font-mono font-bold text-slate-900">
                        {displayRackSerial(rack.serialNumber)}
                      </td>
                      <td className="p-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          isCab ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-700'
                        }`}>
                          {isCab ? 'CABINET' : 'RACK'}
                        </span>
                      </td>
                      <td className="p-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                          isHv ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'
                        }`}>
                          {isHv ? 'HV' : 'LV'}
                        </span>
                      </td>
                      <td className="p-3 font-bold text-emerald-800">
                        {capacityDisplay}
                      </td>
                      <td className="p-3 text-slate-600">
                        <span className="font-semibold">{installedPacks}</span> / {maxSlotsTotal} packs
                      </td>
                      <td className="p-3 font-mono">
                        <button
                          type="button"
                          onClick={() => setQrRack(rack)}
                          className="text-emerald-700 hover:underline flex items-center space-x-1"
                        >
                          <QrCode className="w-3.5 h-3.5 inline" />
                          <span>{rack.qrCode}</span>
                        </button>
                      </td>
                      <td className="p-3">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          rack.status === 'IN_STOCK' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'
                        }`}>
                          {rack.status}
                        </span>
                      </td>
                      <td className="p-3">
                        {rack.status === 'IN_STOCK' && (
                          <div className="flex items-center space-x-1.5">
                            <input
                              value={reference}
                              onChange={e => setReference(e.target.value)}
                              placeholder="Invoice #"
                              className="w-20 rounded-lg border border-slate-200 px-2 py-1 text-xs"
                            />
                            <input
                              value={destination}
                              onChange={e => setDestination(e.target.value)}
                              placeholder="Customer"
                              className="w-24 rounded-lg border border-slate-200 px-2 py-1 text-xs"
                            />
                            <button
                              type="button"
                              disabled={saving || !reference || !destination}
                              onClick={() => void sell(rack)}
                              className="rounded-lg bg-emerald-600 hover:bg-emerald-700 p-1.5 font-bold text-white disabled:opacity-40 transition-colors"
                              title="Mark Sold"
                            >
                              <Truck className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Modals */}
        <ScannerModal
          isOpen={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onScan={handleBatteryScan}
          title={`Scan ${selectedVoltage} Battery Pack`}
          subtitle={`Scan the QR code or serial number of a released ${packKwh} kWh pack`}
        />

        <QRCodeModal
          isOpen={Boolean(qrRack)}
          onClose={() => setQrRack(null)}
          title="Rack & Cabinet Traceability QR"
          qrPayload={qrRack?.qrCode || `${qrRack?.serialNumber}|RACK:${qrRack?.id}` || ''}
          serialNumber={qrRack?.serialNumber || 'RACK'}
          itemType="RACK"
          metadata={{
            template: qrRack?.rackTemplateCode || '-',
            capacity: qrRack?.actualCapacityKwh ? `${qrRack.actualCapacityKwh} kWh` : '-',
            status: qrRack?.status || '-'
          }}
        />
      </div>
    </div>
  );
};
