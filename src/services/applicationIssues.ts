import { isExcludedDuplicateOrMismatch } from '../lib/issueFilters';
import { supabase } from '../lib/supabaseBrowser';
import type { NavView } from '../context/AppContext';

export type IssueCategory = 'PRODUCTION' | 'APPLICATION';
export type IssueSeverity = 'WARNING' | 'ERROR';

export type ApplicationIssue = {
  id: string;
  category: IssueCategory;
  severity: IssueSeverity;
  source: string;
  title: string;
  message: string;
  reference: string;
  occurredAt: string;
  status: string;
  actionView: Extract<NavView, 'scrap' | 'supplier' | 'traceability'> | null;
};

export type IssuePage = {
  issues: ApplicationIssue[];
  hasMore: boolean;
};

export async function getApplicationIssuesPage(offset: number, pageSize: number): Promise<IssuePage> {
  if (!supabase) throw new Error('Database connection is not configured.');

  const end = offset + pageSize - 1;
  const [quarantines, importErrors, failedCells, failedModules, failedControllers, failedBatteries, appErrors] = await Promise.all([
    supabase.from('quarantine_records')
      .select('id,entity_type,entity_id,reason,quarantined_at')
      .eq('status', 'OPEN')
      .order('quarantined_at', { ascending: false })
      .range(offset, end),
    supabase.rpc('get_application_issue_import_rows', { p_offset: offset, p_limit: pageSize }),
    supabase.from('cell_tests')
      .select('id,cell_id,test_type,remarks,tested_at')
      .eq('passed', false)
      .order('tested_at', { ascending: false })
      .range(offset, end),
    supabase.from('module_tests')
      .select('id,module_id,test_type,remarks,tested_at')
      .eq('passed', false)
      .order('tested_at', { ascending: false })
      .range(offset, end),
    supabase.from('controller_tests')
      .select('id,controller_id,controller_type,test_type,tested_at')
      .eq('passed', false)
      .order('tested_at', { ascending: false })
      .range(offset, end),
    supabase.from('battery_tests')
      .select('id,battery_id,test_type,remarks,tested_at')
      .eq('passed', false)
      .order('tested_at', { ascending: false })
      .range(offset, end),
    supabase.from('application_error_events')
      .select('id,occurred_at,source,severity,error_code,message,route,http_method,http_status')
      .order('occurred_at', { ascending: false })
      .range(offset, end),
  ]);

  const failedQuery = [quarantines, importErrors, failedCells, failedModules, failedControllers, failedBatteries, appErrors]
    .find(result => result.error);
  if (failedQuery?.error) throw new Error(`Could not load issue records: ${failedQuery.error.message}`);

  const sources = [quarantines, importErrors, failedCells, failedModules, failedControllers, failedBatteries, appErrors];
  const hasMore = sources.some(result => (result.data?.length || 0) === pageSize);
  const issues: ApplicationIssue[] = [];

  for (const row of quarantines.data || []) {
    if (isExcludedDuplicateOrMismatch(row.reason)) continue;
    issues.push({
      id: `quarantine:${row.id}`,
      category: 'PRODUCTION',
      severity: 'ERROR',
      source: 'Quality quarantine',
      title: `${row.entity_type} requires review`,
      message: row.reason,
      reference: row.entity_id,
      occurredAt: row.quarantined_at,
      status: 'OPEN',
      actionView: 'scrap',
    });
  }

  for (const row of importErrors.data || []) {
    const message = row.error_message || 'Supplier import row was marked invalid.';
    if (isExcludedDuplicateOrMismatch(message)) continue;
    issues.push({
      id: `import:${row.id}`,
      category: 'PRODUCTION',
      severity: 'WARNING',
      source: 'Supplier import',
      title: 'Invalid imported row',
      message,
      reference: row.import_id,
      occurredAt: row.created_at,
      status: 'INVALID',
      actionView: 'supplier',
    });
  }

  const addFailedTestIssues = (
    rows: Array<Record<string, any>>,
    entityType: string | ((row: Record<string, any>) => string),
    entityIdKey: string,
    source: string,
  ) => {
    for (const row of rows) {
      const resolvedEntityType = typeof entityType === 'function' ? entityType(row) : entityType;
      const message = row.remarks || `${row.test_type} test failed.`;
      if (isExcludedDuplicateOrMismatch(`${row.test_type} ${message}`)) continue;
      issues.push({
        id: `test:${resolvedEntityType}:${row.id}`,
        category: 'PRODUCTION',
        severity: 'WARNING',
        source,
        title: `Failed ${row.test_type} test`,
        message,
        reference: `${resolvedEntityType} ${row[entityIdKey]}`,
        occurredAt: row.tested_at,
        status: 'FAILED',
        actionView: 'traceability',
      });
    }
  };

  addFailedTestIssues(failedCells.data || [], 'CELL', 'cell_id', 'Cell quality test');
  addFailedTestIssues(failedModules.data || [], 'MODULE', 'module_id', 'Module quality test');
  addFailedTestIssues(failedControllers.data || [], row => row.controller_type || 'CONTROLLER', 'controller_id', 'Controller test');
  addFailedTestIssues(failedBatteries.data || [], 'BATTERY', 'battery_id', 'Battery quality test');

  for (const row of appErrors.data || []) {
    if (isExcludedDuplicateOrMismatch(`${row.error_code || ''} ${row.message}`)) continue;
    issues.push({
      id: `application:${row.id}`,
      category: 'APPLICATION',
      severity: row.severity,
      source: row.source,
      title: row.error_code || `${row.source} error`,
      message: row.message,
      reference: [row.http_method, row.route, row.http_status].filter(Boolean).join(' · ') || 'No request details',
      occurredAt: row.occurred_at,
      status: 'RECORDED',
      actionView: null,
    });
  }

  issues.sort((left, right) => new Date(right.occurredAt).getTime() - new Date(left.occurredAt).getTime());
  return { issues, hasMore };
}
