-- Power2Go MES — Admin Recycle Bin RPCs (Staging-Tested Before Production)
-- File: 04_recycle_bin_rpcs.sql
-- Security:
--   - All RPCs run as SECURITY DEFINER with fixed search_path = public, recovery, pg_catalog.
--   - Every RPC enforces administrator-only access via recovery.require_admin().
--   - Private recovery schema remains unexposed to PostgREST.

BEGIN;

-- 1. Admin-only guard
CREATE OR REPLACE FUNCTION recovery.require_admin()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, recovery, pg_catalog
AS $$
DECLARE
  v_uid uuid;
  v_is_admin boolean := false;
BEGIN
  v_uid := NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;

  -- Allow direct postgres/service_role in SQL/staging, otherwise require authenticated admin
  IF current_user IN ('postgres', 'service_role') AND v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    LEFT JOIN public.roles r ON r.id = p.role_id
    WHERE p.id = v_uid
      AND (
        p.role_id = 'role-admin'
        OR UPPER(COALESCE(r.name, '')) = 'ADMIN'
        OR public.has_permission('ALL')
        OR public.has_permission('security.view')
      )
  ) INTO v_is_admin;

  IF NOT v_is_admin THEN
    RAISE EXCEPTION 'Forbidden: administrator access required' USING ERRCODE = '42501';
  END IF;

  RETURN v_uid;
END;
$$;

REVOKE ALL ON FUNCTION recovery.require_admin() FROM PUBLIC, anon, authenticated;

-- 2. Helper: check if a record_identity currently exists in its operational table
CREATE OR REPLACE FUNCTION recovery.record_exists(p_table_name text, p_identity jsonb)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, recovery, pg_catalog
AS $$
DECLARE
  v_where text;
  v_exists boolean := false;
BEGIN
  IF p_table_name IS NULL OR p_identity IS NULL THEN
    RETURN false;
  END IF;

  SELECT string_agg(
    format('%I::text = %L', k, v),
    ' AND '
  )
  INTO v_where
  FROM jsonb_each_text(p_identity) AS t(k, v);

  IF v_where IS NULL OR to_regclass(format('public.%I', p_table_name)) IS NULL THEN
    RETURN false;
  END IF;

  EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE %s)', p_table_name, v_where)
  INTO v_exists;

  RETURN COALESCE(v_exists, false);
END;
$$;

REVOKE ALL ON FUNCTION recovery.record_exists(text, jsonb) FROM PUBLIC, anon, authenticated;

-- 3. Summary counts for Recycle Bin cards
CREATE OR REPLACE FUNCTION public.get_recycle_bin_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, recovery, pg_catalog
AS $$
DECLARE
  v_total bigint := 0;
  v_cells bigint := 0;
  v_modules bigint := 0;
  v_batteries bigint := 0;
  v_racks bigint := 0;
BEGIN
  PERFORM recovery.require_admin();

  WITH latest_deletes AS (
    SELECT DISTINCT ON (rh.table_name, rh.record_identity)
      rh.id,
      rh.table_name,
      rh.record_identity
    FROM recovery.record_history rh
    WHERE rh.operation = 'DELETE'
      AND rh.schema_name = 'public'
    ORDER BY rh.table_name, rh.record_identity, rh.id DESC
  ),
  active_deleted AS (
    SELECT ld.*
    FROM latest_deletes ld
    WHERE NOT recovery.record_exists(ld.table_name, ld.record_identity)
      AND NOT EXISTS (
        SELECT 1 FROM recovery.restore_history rst
        WHERE rst.selected_history_version = ld.id
          AND rst.recovery_status = 'COMPLETED'
      )
  )
  SELECT
    count(*),
    count(*) FILTER (WHERE table_name = 'cells'),
    count(*) FILTER (WHERE table_name = 'modules'),
    count(*) FILTER (WHERE table_name = 'batteries'),
    count(*) FILTER (WHERE table_name = 'racks')
  INTO v_total, v_cells, v_modules, v_batteries, v_racks
  FROM active_deleted;

  RETURN jsonb_build_object(
    'total_deleted', COALESCE(v_total, 0),
    'deleted_cells', COALESCE(v_cells, 0),
    'deleted_modules', COALESCE(v_modules, 0),
    'deleted_batteries', COALESCE(v_batteries, 0),
    'deleted_racks', COALESCE(v_racks, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_recycle_bin_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_recycle_bin_summary() TO authenticated, service_role;

-- 4. Paginated deleted records list
CREATE OR REPLACE FUNCTION public.get_recycle_bin_records(
  p_search text DEFAULT NULL,
  p_table_name text DEFAULT NULL,
  p_date date DEFAULT NULL,
  p_limit int DEFAULT 25,
  p_offset int DEFAULT 0
)
RETURNS TABLE (
  id bigint,
  table_name text,
  record_identity jsonb,
  display_serial text,
  deleted_at timestamptz,
  deleted_by uuid,
  deleted_by_name text,
  transaction_id bigint,
  old_data jsonb,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, recovery, pg_catalog
AS $$
DECLARE
  v_search text := NULLIF(TRIM(COALESCE(p_search, '')), '');
  v_table text := NULLIF(TRIM(COALESCE(p_table_name, '')), '');
  v_limit int := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
  v_offset int := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  PERFORM recovery.require_admin();

  RETURN QUERY
  WITH latest_deletes AS (
    SELECT DISTINCT ON (rh.table_name, rh.record_identity)
      rh.id,
      rh.table_name,
      rh.record_identity,
      rh.changed_at,
      rh.changed_by,
      rh.transaction_id,
      rh.old_data
    FROM recovery.record_history rh
    WHERE rh.operation = 'DELETE'
      AND rh.schema_name = 'public'
      AND (v_table IS NULL OR rh.table_name = v_table)
      AND (p_date IS NULL OR rh.changed_at::date = p_date)
    ORDER BY rh.table_name, rh.record_identity, rh.id DESC
  ),
  active_deleted AS (
    SELECT
      ld.id,
      ld.table_name,
      ld.record_identity,
      COALESCE(
        ld.old_data->>'serial_number',
        ld.old_data->>'internal_serial',
        ld.old_data->>'supplier_barcode',
        ld.old_data->>'qr_code',
        ld.old_data->>'name',
        ld.old_data->>'order_number',
        ld.record_identity::text
      ) AS display_serial,
      ld.changed_at AS deleted_at,
      ld.changed_by AS deleted_by,
      COALESCE(pr.full_name, pr.username, ld.changed_by::text, 'System / Direct SQL') AS deleted_by_name,
      ld.transaction_id,
      ld.old_data
    FROM latest_deletes ld
    LEFT JOIN public.profiles pr ON pr.id = ld.changed_by
    WHERE NOT recovery.record_exists(ld.table_name, ld.record_identity)
      AND NOT EXISTS (
        SELECT 1 FROM recovery.restore_history rst
        WHERE rst.selected_history_version = ld.id
          AND rst.recovery_status = 'COMPLETED'
      )
  ),
  filtered AS (
    SELECT *
    FROM active_deleted ad
    WHERE v_search IS NULL
       OR ad.display_serial ILIKE '%' || v_search || '%'
       OR ad.record_identity::text ILIKE '%' || v_search || '%'
       OR ad.table_name ILIKE '%' || v_search || '%'
  )
  SELECT
    f.id,
    f.table_name,
    f.record_identity,
    f.display_serial,
    f.deleted_at,
    f.deleted_by,
    f.deleted_by_name,
    f.transaction_id,
    f.old_data,
    count(*) OVER() AS total_count
  FROM filtered f
  ORDER BY f.deleted_at DESC, f.id DESC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.get_recycle_bin_records(text, text, date, int, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_recycle_bin_records(text, text, date, int, int) TO authenticated, service_role;

-- 5. Preview restore & validate conflicts
CREATE OR REPLACE FUNCTION public.preview_recycle_bin_restore(p_history_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, recovery, pg_catalog
AS $$
DECLARE
  v_rec recovery.record_history%ROWTYPE;
  v_conflicts text[] := ARRAY[]::text[];
  v_supported_tables text[] := ARRAY[
    'suppliers', 'product_templates', 'machine_configurations', 'pallets',
    'bms_units', 'bmu_units', 'cells', 'qr_registry', 'rack_shell_templates',
    'rack_inspection_reports', 'cell_tests', 'module_tests', 'controller_tests',
    'battery_tests', 'quarantine_records', 'warehouse_movements',
    'release_records', 'dispatches', 'sale_history',
    'module_cells', 'rack_packs', 'modules', 'batteries', 'racks'
  ];
  v_serial text;
  v_related jsonb;
BEGIN
  PERFORM recovery.require_admin();

  SELECT * INTO v_rec FROM recovery.record_history WHERE id = p_history_id;
  IF NOT FOUND OR v_rec.operation <> 'DELETE' THEN
    RETURN jsonb_build_object('can_restore', false, 'conflicts', ARRAY['Delete history record not found.']);
  END IF;

  IF NOT (v_rec.table_name = ANY(v_supported_tables)) THEN
    v_conflicts := array_append(v_conflicts, format('Table "%s" is not enabled for automated recovery.', v_rec.table_name));
  END IF;

  IF recovery.record_exists(v_rec.table_name, v_rec.record_identity) THEN
    v_conflicts := array_append(v_conflicts, 'A record with this primary key already exists in the operational table.');
  END IF;

  -- Serial number uniqueness check where applicable
  v_serial := NULLIF(COALESCE(v_rec.old_data->>'serial_number', v_rec.old_data->>'internal_serial'), '');
  IF v_serial IS NOT NULL AND v_rec.table_name IN ('cells', 'modules', 'batteries', 'racks', 'bms_units', 'bmu_units') THEN
    DECLARE v_dup boolean := false;
    BEGIN
      IF v_rec.table_name = 'cells' THEN
        SELECT EXISTS (SELECT 1 FROM public.cells WHERE internal_serial = v_serial) INTO v_dup;
      ELSIF v_rec.table_name = 'modules' THEN
        SELECT EXISTS (SELECT 1 FROM public.modules WHERE serial_number = v_serial) INTO v_dup;
      ELSIF v_rec.table_name = 'batteries' THEN
        SELECT EXISTS (SELECT 1 FROM public.batteries WHERE serial_number = v_serial) INTO v_dup;
      ELSIF v_rec.table_name = 'racks' THEN
        SELECT EXISTS (SELECT 1 FROM public.racks WHERE serial_number = v_serial) INTO v_dup;
      ELSIF v_rec.table_name = 'bms_units' THEN
        SELECT EXISTS (SELECT 1 FROM public.bms_units WHERE serial_number = v_serial) INTO v_dup;
      ELSIF v_rec.table_name = 'bmu_units' THEN
        SELECT EXISTS (SELECT 1 FROM public.bmu_units WHERE serial_number = v_serial) INTO v_dup;
      END IF;
      IF v_dup THEN
        v_conflicts := array_append(v_conflicts, format('Serial number "%s" is already in use.', v_serial));
      END IF;
    END;
  END IF;

  -- Related records in same transaction
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', rh.id,
    'table_name', rh.table_name,
    'operation', rh.operation,
    'record_identity', rh.record_identity
  ) ORDER BY rh.id), '[]'::jsonb)
  INTO v_related
  FROM recovery.record_history rh
  WHERE rh.transaction_id = v_rec.transaction_id
    AND rh.id <> v_rec.id;

  RETURN jsonb_build_object(
    'can_restore', (array_length(v_conflicts, 1) IS NULL),
    'conflicts', to_jsonb(v_conflicts),
    'table_name', v_rec.table_name,
    'record_identity', v_rec.record_identity,
    'transaction_id', v_rec.transaction_id,
    'related_records', v_related,
    'old_data', v_rec.old_data
  );
END;
$$;

REVOKE ALL ON FUNCTION public.preview_recycle_bin_restore(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_recycle_bin_restore(bigint) TO authenticated, service_role;

-- 6. Execute validated restore inside a single transaction
CREATE OR REPLACE FUNCTION public.restore_recycle_bin_record(p_history_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, recovery, pg_catalog
AS $$
DECLARE
  v_uid uuid;
  v_rec recovery.record_history%ROWTYPE;
  v_preview jsonb;
  v_op_id uuid := gen_random_uuid();
BEGIN
  v_uid := recovery.require_admin();

  SELECT * INTO v_rec FROM recovery.record_history WHERE id = p_history_id;
  IF NOT FOUND OR v_rec.operation <> 'DELETE' THEN
    RAISE EXCEPTION 'Delete history record % not found', p_history_id;
  END IF;

  -- Re-run validation inside the same transaction
  v_preview := public.preview_recycle_bin_restore(p_history_id);
  IF NOT COALESCE((v_preview->>'can_restore')::boolean, false) THEN
    RAISE EXCEPTION 'Restore blocked: %', v_preview->>'conflicts';
  END IF;

  -- Insert exact typed row using jsonb_populate_record
  EXECUTE format(
    'INSERT INTO public.%I SELECT * FROM jsonb_populate_record(NULL::public.%I, $1);',
    v_rec.table_name,
    v_rec.table_name
  ) USING v_rec.old_data;

  INSERT INTO recovery.restore_history (
    recovery_operation_id, requested_by, affected_records,
    selected_history_version, validation_result, recovery_status, completed_at
  ) VALUES (
    v_op_id, v_uid,
    jsonb_build_array(jsonb_build_object('table_name', v_rec.table_name, 'record_identity', v_rec.record_identity)),
    p_history_id, v_preview, 'COMPLETED', now()
  );

  RETURN jsonb_build_object(
    'success', true,
    'recovery_operation_id', v_op_id,
    'table_name', v_rec.table_name,
    'record_identity', v_rec.record_identity
  );
END;
$$;

REVOKE ALL ON FUNCTION public.restore_recycle_bin_record(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_recycle_bin_record(bigint) TO authenticated, service_role;

COMMIT;
