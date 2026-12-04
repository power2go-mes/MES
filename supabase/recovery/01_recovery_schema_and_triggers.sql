-- Power2Go MES — Independent Database Recovery Layer
-- File: 01_recovery_schema_and_triggers.sql
-- Purpose: Create private recovery schema, record_history, restore_history,
--          capture_changes() trigger function, and explicit table triggers.
-- Fail-Closed Policy: If recovery.record_history insert fails, the originating
-- transaction rolls back so no unrecorded data loss occurs. Use 03_emergency_rollback.sql
-- to disable triggers immediately if recovery storage/availability is impacted.

BEGIN;

-- 1. Private schema (not exposed to PostgREST / Data API)
CREATE SCHEMA IF NOT EXISTS recovery;
REVOKE ALL ON SCHEMA recovery FROM PUBLIC, anon, authenticated;

-- 2. Centralized history table
CREATE TABLE IF NOT EXISTS recovery.record_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  record_identity jsonb NOT NULL,
  new_record_identity jsonb,
  operation text NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE', 'BASELINE')),
  old_data jsonb,
  new_data jsonb,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid,
  session_db_user text NOT NULL DEFAULT session_user,
  transaction_id bigint NOT NULL DEFAULT txid_current(),
  schema_version text NOT NULL DEFAULT '1.0',
  source text NOT NULL DEFAULT 'trigger'
);

REVOKE ALL ON TABLE recovery.record_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE recovery.record_history_id_seq FROM PUBLIC, anon, authenticated;

-- Minimal necessary indexes
CREATE INDEX IF NOT EXISTS idx_recovery_table_time
  ON recovery.record_history (table_name, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_recovery_txid
  ON recovery.record_history (transaction_id);
CREATE INDEX IF NOT EXISTS idx_recovery_identity
  ON recovery.record_history USING gin (record_identity);

-- 3. Future restoration audit table
CREATE TABLE IF NOT EXISTS recovery.restore_history (
  recovery_operation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_by uuid,
  requested_at timestamptz NOT NULL DEFAULT now(),
  affected_records jsonb NOT NULL,
  selected_history_version bigint,
  validation_result jsonb,
  recovery_status text NOT NULL,
  completed_at timestamptz,
  failure_reason text
);

REVOKE ALL ON TABLE recovery.restore_history FROM PUBLIC, anon, authenticated;

-- 4. Helper to extract single or composite primary key JSONB from a row
CREATE OR REPLACE FUNCTION recovery.extract_pk(p_row jsonb, p_pk_cols text[])
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = recovery, pg_catalog
AS $$
DECLARE
  v_col text;
  v_res jsonb := '{}'::jsonb;
BEGIN
  FOREACH v_col IN ARRAY p_pk_cols LOOP
    v_res := v_res || jsonb_build_object(v_col, p_row -> v_col);
  END LOOP;
  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION recovery.extract_pk(jsonb, text[]) FROM PUBLIC, anon, authenticated;

-- 5. Generic change-capture trigger function
-- Pass PK column names via TG_ARGV (e.g. EXECUTE FUNCTION recovery.capture_changes('id')
-- or EXECUTE FUNCTION recovery.capture_changes('module_id', 'cell_id')).
CREATE OR REPLACE FUNCTION recovery.capture_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = recovery, pg_catalog
AS $$
DECLARE
  v_pk_cols text[];
  v_old_json jsonb;
  v_new_json jsonb;
  v_old_pk jsonb;
  v_new_pk jsonb;
  v_uid uuid;
BEGIN
  IF TG_NARGS = 0 THEN
    RAISE EXCEPTION 'recovery.capture_changes() requires at least one primary key column argument';
  END IF;

  v_pk_cols := TG_ARGV;
  v_uid := NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;

  IF TG_OP = 'DELETE' THEN
    v_old_json := to_jsonb(OLD);
    v_old_pk := recovery.extract_pk(v_old_json, v_pk_cols);
    INSERT INTO recovery.record_history (
      schema_name, table_name, record_identity, new_record_identity,
      operation, old_data, new_data, changed_by, session_db_user
    ) VALUES (
      TG_TABLE_SCHEMA, TG_TABLE_NAME, v_old_pk, NULL,
      'DELETE', v_old_json, NULL, v_uid, session_user
    );
    RETURN OLD;

  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD IS NOT DISTINCT FROM NEW THEN
      RETURN NEW;
    END IF;
    v_old_json := to_jsonb(OLD);
    v_new_json := to_jsonb(NEW);
    v_old_pk := recovery.extract_pk(v_old_json, v_pk_cols);
    v_new_pk := recovery.extract_pk(v_new_json, v_pk_cols);
    INSERT INTO recovery.record_history (
      schema_name, table_name, record_identity, new_record_identity,
      operation, old_data, new_data, changed_by, session_db_user
    ) VALUES (
      TG_TABLE_SCHEMA, TG_TABLE_NAME, v_old_pk,
      CASE WHEN v_new_pk IS DISTINCT FROM v_old_pk THEN v_new_pk ELSE NULL END,
      'UPDATE', v_old_json, v_new_json, v_uid, session_user
    );
    RETURN NEW;

  ELSIF TG_OP = 'INSERT' THEN
    v_new_json := to_jsonb(NEW);
    v_new_pk := recovery.extract_pk(v_new_json, v_pk_cols);
    INSERT INTO recovery.record_history (
      schema_name, table_name, record_identity, new_record_identity,
      operation, old_data, new_data, changed_by, session_db_user
    ) VALUES (
      TG_TABLE_SCHEMA, TG_TABLE_NAME, v_new_pk, v_new_pk,
      'INSERT', NULL, v_new_json, v_uid, session_user
    );
    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION recovery.capture_changes() FROM PUBLIC, anon, authenticated;

-- 6. Explicit triggers on verified application-owned operational tables
-- Note: auth.* and storage.* are intentionally excluded.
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
      EXECUTE format('DROP TRIGGER IF EXISTS trg_recovery_capture ON public.%I;', v_rec.tbl);
      EXECUTE format(
        'CREATE TRIGGER trg_recovery_capture AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION recovery.capture_changes(%s);',
        v_rec.tbl,
        (SELECT string_agg(quote_literal(c), ', ') FROM unnest(v_rec.pk_cols) AS c)
      );
    END IF;
  END LOOP;
END;
$$;

COMMIT;
