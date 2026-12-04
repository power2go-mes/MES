export type DemoMetric = {
  label: string;
  value: string;
  tone?: 'default' | 'success' | 'warning' | 'danger';
};

export type DemoStation = {
  number: string;
  name: string;
  icon: 'container' | 'issue' | 'testing' | 'module' | 'welding' | 'pack' | 'qc' | 'rack' | 'fat';
  status: 'Running' | 'Warning';
  unit: string;
  input: string;
  checks: string[];
  output: string;
  metrics: DemoMetric[];
};

export const FLOOR_MONITORING_KPIS = [
  { label: 'Cells In Stock', value: '4,169', icon: 'cells' },
  { label: 'Floor Stock', value: '512', icon: 'floor' },
  { label: 'Modules (Today)', value: '237', icon: 'module' },
  { label: 'Packs (Today)', value: '137', icon: 'pack' },
  { label: 'Racks (Today)', value: '16', icon: 'rack' },
  { label: 'Line Efficiency', value: '92.4%', icon: 'efficiency' },
] as const;

export const FLOOR_MONITORING_STATIONS: DemoStation[] = [
  {
    number: '01', name: 'Container Stock', icon: 'container', status: 'Running', unit: 'Cells · pallets · boxes',
    input: 'Supplier cell sheets / incoming cells',
    checks: ['Import supplier Excel sheet.', 'Register cell serial numbers.', 'Assign pallets and boxes.', 'Missing / duplicate verification.'],
    output: 'Cells → IN_STOCK',
    metrics: [
      { label: 'Received', value: '4,500' }, { label: 'Registered', value: '4,169' },
      { label: 'Pallets', value: '82' }, { label: 'Boxes', value: '240' }, { label: 'Duplicates', value: '0' },
    ],
  },
  {
    number: '02', name: 'Material Issuing', icon: 'issue', status: 'Running', unit: 'Cells',
    input: 'IN_STOCK cells / pallets',
    checks: ['Scan pallet QR.', 'Select full pallet or individual cells.', 'Verify availability and eligibility.', 'Transfer to production floor.'],
    output: 'Cells → FLOOR_STOCK',
    metrics: [
      { label: 'Requested', value: '700' }, { label: 'Transferred', value: '512' },
      { label: 'Pending', value: '188', tone: 'warning' }, { label: 'Rejected', value: '0' },
    ],
  },
  {
    number: '03', name: 'Cell Testing', icon: 'testing', status: 'Running', unit: 'Cells',
    input: 'FLOOR_STOCK cells',
    checks: ['Scan cell serial.', 'Check individual cell-to-cell IR (ΔIR).', 'Record or verify OCV, grade, condition.', 'Mark cell test result (Pass / Hold / Fail).'],
    output: 'Tested cells → Ready for Module Assembly',
    metrics: [
      { label: 'Queue', value: '120' }, { label: 'In Process', value: '35' },
      { label: 'Passed', value: '300', tone: 'success' }, { label: 'Hold', value: '12', tone: 'warning' },
      { label: 'Failed', value: '8', tone: 'danger' },
    ],
  },
  {
    number: '04', name: 'Module Assembly', icon: 'module', status: 'Running', unit: 'Modules',
    input: 'Tested cells (from S03)',
    checks: ['Select 8S or 12S configuration.', 'Scan and assign cells.', 'Verify IR/OCV compatibility and limits.', 'Perform physical module assembly.', 'Generate module ID and QR label.'],
    output: 'QR-labelled module → Welding',
    metrics: [
      { label: 'Queue', value: '28' }, { label: 'In Process', value: '14' },
      { label: 'Completed', value: '28', tone: 'success' }, { label: 'Hold', value: '0' }, { label: 'Failed', value: '0' },
    ],
  },
  {
    number: '05', name: 'Laser Welding & Module Testing', icon: 'welding', status: 'Running', unit: 'Modules',
    input: 'QR-labelled modules (from S04)',
    checks: ['Scan module QR and load details.', 'Perform laser welding.', 'Welding quality inspection and test.', 'Measure complete module IR.', 'Record results and operator acknowledgement.'],
    output: 'Approved module → Pack Assembly',
    metrics: [
      { label: 'Queue', value: '16' }, { label: 'In Process', value: '6' },
      { label: 'Passed', value: '22', tone: 'success' }, { label: 'Failed', value: '3', tone: 'danger' },
      { label: 'Rework', value: '2', tone: 'warning' },
    ],
  },
  {
    number: '06', name: 'Battery Pack Assembly', icon: 'pack', status: 'Running', unit: 'Battery packs',
    input: 'Approved modules (from S05)',
    checks: ['Select pack template / resume pack.', 'Scan completed module QRs.', 'Assign BMS or BMU.', 'Complete physical assembly and wiring.'],
    output: 'Assembled pack → QC',
    metrics: [
      { label: 'Queue', value: '12' }, { label: 'In Process', value: '9' },
      { label: 'Completed', value: '17', tone: 'success' }, { label: 'Hold', value: '0' }, { label: 'Failed', value: '0' },
    ],
  },
  {
    number: '07', name: 'Battery Pack QC', icon: 'qc', status: 'Warning', unit: 'Battery packs',
    input: 'Assembled packs (from S06)',
    checks: ['Scan pack identification.', 'Record pack IR.', 'Electrical and functional QC.', 'Final QC decision (Pass / Fail).', 'Generate pack QR on pass.'],
    output: 'Released pack → Rack Assembly / Warehouse',
    metrics: [
      { label: 'Queue', value: '6' }, { label: 'In Process', value: '4' },
      { label: 'Passed', value: '13', tone: 'success' }, { label: 'Failed', value: '1', tone: 'danger' },
      { label: 'Rework', value: '1', tone: 'warning' },
    ],
  },
  {
    number: '08', name: 'Rack / Cabinet Assembly', icon: 'rack', status: 'Running', unit: 'Racks / cabinets',
    input: 'Released packs (from S07)',
    checks: ['Select LV or HV configuration.', 'Select rack / cabinet shell.', 'Scan compatible released packs.', 'Assign packs to slots.', 'Complete physical assembly.'],
    output: 'Assembled rack/cabinet → Final QC',
    metrics: [
      { label: 'Queue', value: '4' }, { label: 'In Process', value: '5' },
      { label: 'Completed', value: '3', tone: 'success' }, { label: 'Hold', value: '0' }, { label: 'Failed', value: '0' },
    ],
  },
  {
    number: '09', name: 'Rack QC & FAT', icon: 'fat', status: 'Running', unit: 'Racks / cabinets',
    input: 'Assembled racks/cabinets (from S08)',
    checks: ['Verify physical assembly.', 'Check voltage and polarity.', 'Communication checks.', 'Upload FAT report (optional).', 'Final approval and generate rack QR.'],
    output: 'Finished rack/cabinet → Inventory / Dispatch',
    metrics: [
      { label: 'Queue', value: '2' }, { label: 'In Process', value: '2' },
      { label: 'Passed', value: '10', tone: 'success' }, { label: 'Failed', value: '0' },
      { label: 'Dispatched', value: '4' },
    ],
  },
];

export const FLOOR_MONITORING_SUMMARIES = {
  rework: { modules: '2', packs: '1', racks: '0', total: '3' },
  warehouse: [
    { location: 'Karachi', packs: '33', racks: '9' },
    { location: 'Lahore', packs: '12', racks: '9' },
  ],
  warehouseTotal: '63',
  dispatch: [
    { label: 'Today', value: '4' },
    { label: 'This Week', value: '12' },
    { label: 'This Month', value: '35' },
  ],
} as const;
