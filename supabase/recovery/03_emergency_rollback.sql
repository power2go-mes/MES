-- Power2Go MES — Emergency Rollback
-- File: 03_emergency_rollback.sql
-- Purpose: Immediately disable/remove ONLY the recovery triggers while preserving
--          all captured history in recovery.record_history.

BEGIN;

DO $$
DECLARE
  v_tbl text;
BEGIN
  FOR v_tbl IN
    SELECT DISTINCT event_object_table
    FROM information_schema.triggers
    WHERE trigger_schema = 'public'
      AND trigger_name = 'trg_recovery_capture'
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_recovery_capture ON public.%I;', v_tbl);
  END LOOP;
END;
$$;

COMMIT;
