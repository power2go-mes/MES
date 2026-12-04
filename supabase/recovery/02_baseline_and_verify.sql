-- Power2Go MES — Baseline Initialization & Verification
-- File: 02_baseline_and_verify.sql
-- Run AFTER 01_recovery_schema_and_triggers.sql.
-- Uses REPEATABLE READ transaction isolation so concurrent writes captured
-- by triggers are never missed or duplicated.

BEGIN;
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;

DO $$
DECLARE
  v_rec record;
BEGIN
  FOR v_rec IN
    SELECT * FROM (VALUES
      ('roles', ARRAY['id']),
      ('permissions', ARRAY['id']),
      ('role_permissions', ARRAY['role_id', 'permission_id']),
      ('profiles', ARRAY['id']),
      ('product_templates', ARRAY['id']),
      ('suppliers', ARRAY['id']),
      ('machine_configurations', ARRAY['id']),
      ('qr_registry', ARRAY['qr_code']),
      ('rack_inspection_reports', ARRAY['id']),
      ('rack_shell_templates', ARRAY['id']),
      ('rack_shell_inventory', ARRAY['shell_template_id']),
      ('rack_shell_inventory_movements', ARRAY['id']),
      ('supplier_imports', ARRAY['id']),
      ('supplier_import_rows', ARRAY['id']),
      ('pallets', ARRAY['id']),
      ('production_orders', ARRAY['id']),
      ('bms_units', ARRAY['id']),
      ('bmu_units', ARRAY['id']),
      ('batteries', ARRAY['id']),
      ('modules', ARRAY['id']),
      ('cells', ARRAY['id']),
      ('module_cells', ARRAY['module_id', 'cell_id']),
      ('racks', ARRAY['id']),
      ('rack_packs', ARRAY['rack_id', 'battery_id']),
      ('cell_tests', ARRAY['id']),
      ('module_tests', ARRAY['id']),
      ('controller_tests', ARRAY['id']),
      ('battery_tests', ARRAY['id']),
      ('quarantine_records', ARRAY['id']),
      ('warehouse_movements', ARRAY['id']),
      ('release_records', ARRAY['id']),
      ('dispatches', ARRAY['id']),
      ('sale_history', ARRAY['id']),
      ('genealogy_records', ARRAY['id']),
      ('lifecycle_events', ARRAY['id'])
    ) AS t(tbl, pk_cols)
  LOOP
    IF to_regclass(format('public.%I', v_rec.tbl)) IS NOT NULL THEN
      EXECUTE format(
        'INSERT INTO recovery.record_history (schema_name, table_name, record_identity, new_record_identity, operation, old_data, new_data, source) ' ||
        'SELECT %L, %L, recovery.extract_pk(to_jsonb(src), %L), recovery.extract_pk(to_jsonb(src), %L), ''BASELINE'', NULL, to_jsonb(src), ''baseline_init'' ' ||
        'FROM public.%I src;',
        'public', v_rec.tbl, v_rec.pk_cols, v_rec.pk_cols, v_rec.tbl
      );
    END IF;
  END LOOP;
END;
$$;

COMMIT;

-- Verification 1: Protected table trigger coverage
SELECT
  c.relname AS table_name,
  EXISTS (
    SELECT 1 FROM information_schema.triggers t
    WHERE t.trigger_schema = 'public'
      AND t.event_object_table = c.relname
      AND t.trigger_name = 'trg_recovery_capture'
  ) AS recovery_trigger_active
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
ORDER BY c.relname;

-- Verification 2: Storage consumption monitoring
SELECT
  pg_size_pretty(pg_database_size(current_database())) AS total_db_size,
  pg_size_pretty(pg_total_relation_size('recovery.record_history')) AS recovery_history_size,
  (SELECT count(*) FROM recovery.record_history) AS total_history_rows;
