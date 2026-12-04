# Power2Go MES — Database Recovery Layer: Read-Only Audit & Implementation Plan

> **Status**: Read-Only Audit & Implementation Plan (For Review & Approval Only — **No code or database changes have been made**).
> **Date**: 2026-12-04
> **Scope**: Independent, additive `recovery` schema in Supabase PostgreSQL to preserve all existing and future manufacturing data without disturbing the live MES.

---

## 1. Executive Summary

Power2Go MES currently uses **Supabase PostgreSQL** as its primary operational database and **Supabase Auth** (`auth.users` + `public.profiles`) for authentication. While `public.audit_logs` records high-level action strings, **physical deletions (`DELETE`) and in-place updates (`UPDATE`) permanently overwrite or remove rows**—including via `ON DELETE CASCADE` foreign keys and destructive RPCs such as `delete_battery_cascade`, `delete_module_transaction`, and `delete_rack_transaction`.

**Recommendation**: Implement **Option B — Centralized Private `recovery` Schema (`recovery.record_history` + `recovery.restore_history`)** paired with **Option D (Independent External `pg_dump` + Storage Backups)**.
- **Zero disruption**: Existing `public` tables, RLS policies, API endpoints, and manufacturing workflows remain untouched.
- **Fail-safe**: Row-level `AFTER INSERT OR UPDATE OR DELETE` triggers capture full JSONB before/after snapshots grouped by `txid_current()`, with an explicit failure policy.
- **Private & isolated**: The `recovery` schema is **not** exposed via PostgREST/Data API, has no cascading foreign keys to `public` tables, and is restricted to privileged/admin roles.

---

## 2. Current MES Architecture

- **Frontend**: React + TypeScript + Vite (`src/components/**`), communicating with Supabase via `@supabase/supabase-js` (`src/services/api.ts`).
- **Supabase Client**: Initialized in `src/services/api.ts` with `supabase` (a camelCase/snake_case proxy wrapper) and `rawSupabase` (direct client for RPCs and raw queries).
- **Backend / Server**: `server.ts` serves the Vite/production app; core business logic and multi-table transactions live in **52 PostgreSQL RPC functions** (`supabase/power2go_mes.sql` + `supabase/migrations/*.sql`).
- **Authentication & Authorization**: Supabase Auth (`auth.users`) linked via `on_auth_user_created` trigger to `public.profiles`, `public.roles`, `public.permissions`, and `public.role_permissions`, enforced via `public.has_permission()` / `public.require_permission()`.
- **Existing Audit**: `public.audit_logs` (protected by `trg_reject_audit_mutation`) and `public.lifecycle_events` / `public.genealogy_records` log events, **not** full row-level before/after snapshots.

---

## 3. Actual Database Audit Findings

### Verified from `supabase/power2go_mes.sql` & `supabase/migrations/*.sql`:
- **Application Schema**: `public` (32 operational tables).
- **Managed Schemas**: `auth` (Supabase Auth), `storage` (Supabase Storage for FAT PDFs/attachments).
- **Triggers (7)**:
  - `on_auth_user_created` ON `auth.users`
  - `trg_reject_audit_mutation` ON `public.audit_logs`
  - `trg_register_imported_pallet` ON `public.cells`
  - `trg_sync_bms_assignment_status` ON `public.bms_units`
  - `trg_sync_bmu_assignment_status` ON `public.bmu_units`
  - `release_cells_before_battery_delete` ON `public.batteries`
  - `trg_sync_module_lifecycle_status` ON `public.modules`
- **Functions (52)**: Transaction RPCs covering cell imports, module assembly, pack assembly, rack assembly, QC testing, quarantine, warehouse movements, dispatches, sales, and deletions.
- **Foreign Key `ON DELETE` Distribution**:
  - `ON DELETE CASCADE`: **12**
  - `ON DELETE RESTRICT`: **12**
  - `ON DELETE SET NULL`: **21**

### Live Database Introspection Blocker (Honest Disclosure):
- Attempting read-only OpenAPI introspection via `VITE_SUPABASE_ANON_KEY` returned `TABLES: []`, `RPCS: []` because anonymous schema introspection is restricted and no direct `psql` / service-role connection is configured in this workspace.
- Therefore, **exact live table sizes (`pg_total_relation_size`), `pg_database_size()`, and live row counts** must be verified in the Supabase SQL Editor during **Phase 0** before activating baseline capture.

---

## 4. Operational Table Inventory (32 Tables in `public`)

| Category | Tables | Primary Key Type |
|---|---|---|
| **Auth & RBAC** | `roles`, `permissions`, `role_permissions`, `profiles` | `text` / `uuid` |
| **Templates & Config** | `product_templates`, `suppliers`, `machine_configurations`, `qr_registry` | `text` / `uuid` |
| **Imports & Orders** | `supplier_imports`, `supplier_import_rows`, `pallets`, `production_orders` | `text` / `uuid` |
| **Core Manufacturing** | `cells`, `modules`, `module_cells`, `bms_units`, `bmu_units`, `batteries`, `racks`, `rack_packs` | `text` / `uuid` (composite on `module_cells`, `rack_packs`) |
| **Testing & QC** | `cell_tests`, `module_tests`, `controller_tests`, `battery_tests`, `quarantine_records` | `text` / `uuid` |
| **Warehouse & Sales** | `warehouse_movements`, `release_records`, `dispatches`, `sale_history` | `text` / `uuid` |
| **Audit & Events** | `audit_logs`, `genealogy_records`, `lifecycle_events` | `text` / `uuid` |

*(Plus any migration-added tables such as `rack_shell_templates` / `rack_inspection_reports` in `supabase/migrations/`.)*

---

## 5. Manufacturing Dependency Map

```text
suppliers ──▶ supplier_imports ──▶ supplier_import_rows
                   │
                   ▼
                pallets ◀──(trigger)── cells
                                         │
                                    module_cells
                                         │
                                         ▼
product_templates ──▶ batteries ◀──── modules
   │                    │    ▲
   │                    ▼    └── bms_units / bmu_units
   │                 rack_packs
   │                    │
   └──────────────────▶ racks
                          │
        ┌─────────────────┼─────────────────┐
        ▼                 ▼                 ▼
warehouse_movements   dispatches       sale_history
```

- **Testing & Quarantine**: `cell_tests`, `module_tests`, `controller_tests`, `battery_tests`, and `quarantine_records` reference their respective parent entities.

---

## 6. Existing Deletion Behavior

- **`deleteBattery(id)`**: Calls `delete_battery_cascade` RPC. Historically, cascade/trigger behavior could delete linked `modules` or leave `cells` with stale `reserved_for_battery_id`. (Recent `api.ts` pre-unassignment mitigates this at the app layer, but direct SQL/RPC calls still pose risk.)
- **`deleteRack(rackId)`**: Calls `delete_rack_transaction` RPC; `rack_packs` links are removed and `batteries` should return to `IN_STOCK`.
- **`deleteModule(id)`**: Calls `delete_module_transaction` RPC; `module_cells` links are removed and `cells` return to `FLOOR_STOCK`.
- **`delete_scrap_cell_transaction` / `remove_quarantine_cell_transaction`**: Permanently deletes cell rows.
- **`ON DELETE CASCADE` (12 FKs)**: Deleting a parent row automatically deletes child rows (e.g., test records, import rows, join-table rows) without an application-level undo.

---

## 7. Identified Data-Loss Risks

1. **Permanent `DELETE` via RPCs or UI bulk-delete**: No row-level snapshot exists once `DELETE` commits.
2. **Silent `ON DELETE CASCADE` removals**: Deleting a parent removes child test/join records invisibly.
3. **In-place `UPDATE` overwrites**: Updating `serial_number`, `lifecycle_status`, `status`, `bms_id`, `bmu_id`, or `inspection_report` overwrites previous values permanently.
4. **Accidental `TRUNCATE` or `DROP TABLE`**: Ordinary row-level triggers do **not** fire on `TRUNCATE` or DDL (`DROP`/`ALTER`).

---

## 8. Architecture Options Comparison

| Criterion | Option A: Individual History Tables | Option B: Centralized JSONB (`recovery.record_history`) | Option C: Logical Replication CDC | Option D: Hybrid (Centralized JSONB + External `pg_dump`) |
|---|---|---|---|---|
| **Implementation Complexity** | High (32+ tables to maintain) | Low (1 main table + 1 trigger fn) | High (requires external CDC worker) | Low–Medium |
| **MES Compatibility** | High | **Highest (zero app changes)** | High | **Highest** |
| **Schema Migration Compatibility** | Poor (every `ALTER` breaks history table) | **Excellent (JSONB adapts automatically)** | Good | **Excellent** |
| **Bulk Cell Import Performance** | Medium | Medium–High (single `INSERT` per row) | Best (async) | Medium–High |
| **Supabase Plan Compatibility** | All plans | **All plans** | Requires Replication / external host | **All plans** |
| **Disaster Recovery (Project Loss)** | No | No | Yes (if external) | **Yes** |

**Recommendation**: **Option D (Hybrid)** — Centralized private `recovery` schema (`Option B`) for instant row/transaction-level history + scheduled external `pg_dump` & Storage backup for full disaster recovery.

---

## 9. Recommended Recovery Architecture

- **Private Schema**: `recovery` (excluded from Supabase Data API exposed schemas).
- **Core Table**: `recovery.record_history` storing `JSONB` `old_data` and `new_data`, `txid_current()`, `auth.uid()`, `current_user`, `changed_at`, and `record_identity`.
- **Configuration**: Lightweight `recovery.protected_tables` (optional, or direct trigger attachment per table to avoid extra `SELECT` overhead on every write).
- **Restoration Log**: `recovery.restore_history` for future admin-only restore operations.
- **No Foreign Keys to `public`**: `recovery` tables never reference `public` tables, guaranteeing independence from `ON DELETE CASCADE`.

---

## 10. Proposed Database Objects (For Review Only)

1. **`recovery.record_history`**:
   - `id` (`bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY`)
   - `schema_name` (`text NOT NULL`)
   - `table_name` (`text NOT NULL`)
   - `record_identity` (`jsonb NOT NULL` — supports UUID, text, integer, and composite PKs)
   - `operation` (`text NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE'))`)
   - `old_data` (`jsonb`)
   - `new_data` (`jsonb`)
   - `changed_at` (`timestamptz NOT NULL DEFAULT now()`)
   - `changed_by` (`uuid` — from `NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid`)
   - `database_role` (`text NOT NULL DEFAULT current_user`)
   - `transaction_id` (`bigint NOT NULL DEFAULT txid_current()`)
   - `source` (`text DEFAULT 'trigger'`)
2. **`recovery.restore_history`**:
   - `recovery_operation_id` (`uuid PRIMARY KEY DEFAULT gen_random_uuid()`)
   - `requested_by` (`uuid`), `requested_at` (`timestamptz DEFAULT now()`)
   - `affected_records` (`jsonb`), `selected_history_version` (`bigint`)
   - `validation_result` (`jsonb`), `recovery_status` (`text`), `completed_at` (`timestamptz`), `failure_reason` (`text`)
3. **`recovery.capture_changes()`**:
   - `SECURITY DEFINER` trigger function with `SET search_path = recovery, pg_catalog`.

---

## 11. Automatic Change-Capture Strategy

- **INSERT**: Captures `new_data = to_jsonb(NEW)`, `old_data = NULL`.
- **UPDATE**: Captures `old_data = to_jsonb(OLD)`, `new_data = to_jsonb(NEW)` (only if `OLD IS DISTINCT FROM NEW`).
- **DELETE**: Captures `old_data = to_jsonb(OLD)`, `new_data = NULL`.
- **Cascades & RPCs**: Because PostgreSQL `AFTER` row triggers fire for every row affected by `ON DELETE CASCADE`, RPCs, and bulk imports within the same transaction, all related changes share the same `transaction_id` (`txid_current()`).
- **Limitations (Explicit)**:
  - `TRUNCATE` and `DROP TABLE` do **not** fire row-level `DELETE` triggers. (Mitigation: restrict `TRUNCATE`/`DROP` privileges and use external `pg_dump` backups.)
  - `DISABLE TRIGGER` by a superuser/owner bypasses capture.

---

## 12. Baseline Initialization Strategy

1. **Consistent Snapshot**: Run `BEGIN; SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;` (or capture during a brief low-traffic window) and `INSERT INTO recovery.record_history (...) SELECT ..., 'BASELINE', NULL, to_jsonb(t), ... FROM public.<table> t;`.
2. **Avoid Duplicates**: Attach triggers *first* or use `REPEATABLE READ` snapshot + `changed_at` boundary so concurrent writes are captured cleanly without gaps.
3. **Verification**: Compare `COUNT(*)` per table in `public` vs `BASELINE` rows in `recovery.record_history`.

---

## 13. Protected Table Coverage Matrix

- **Tier 1 (Critical Manufacturing & Inventory — Must Protect)**: `cells`, `modules`, `module_cells`, `bms_units`, `bmu_units`, `batteries`, `racks`, `rack_packs`, `pallets`, `supplier_imports`, `supplier_import_rows`, `production_orders`, `warehouse_movements`, `dispatches`, `sale_history`, `quarantine_records`, `release_records`.
- **Tier 2 (Testing & Config)**: `cell_tests`, `module_tests`, `controller_tests`, `battery_tests`, `product_templates`, `suppliers`, `profiles`, `roles`, `role_permissions`.
- **Excluded**: `public.audit_logs` (already append-only), `auth.*` (Supabase-managed), `storage.*` (Supabase-managed).

---

## 14. Security & Permission Architecture

- `REVOKE ALL ON SCHEMA recovery FROM PUBLIC, anon, authenticated;`
- `GRANT USAGE ON SCHEMA recovery TO postgres, service_role;` (and future admin-only RPCs).
- `recovery.capture_changes()` uses `SECURITY DEFINER` with `SET search_path = recovery, pg_catalog` so normal users can write to `public` tables without having direct `INSERT`/`UPDATE`/`DELETE` privileges on `recovery.record_history`.
- **Limitation**: Project owners / `postgres` / `service_role` can still bypass or drop `recovery` if credentials are compromised; external backups are required for true immutability.

---

## 15. Performance Impact Assessment

- **Write Overhead**: Adds 1 `INSERT` into `recovery.record_history` per row mutated. For single-row UI actions, overhead is negligible (~1–3 ms).
- **Bulk Cell Imports**: Importing 1,000+ cells in one transaction will double the row inserts and generate additional WAL.
- **Failure Policy Recommendation**:
  - **Fail-Closed (Default)**: If `recovery.record_history` insert fails, the originating transaction rolls back—guaranteeing no unrecorded data loss.
  - **Emergency Bypass**: If `recovery` ever causes a production outage, disabling the trigger (`ALTER TABLE ... DISABLE TRIGGER trg_recovery_capture`) immediately restores normal writes without data loss.

---

## 16. Storage Growth Estimates

*(Estimates below are modeled across Low / Medium / High write scenarios because live `pg_total_relation_size` could not be queried via anon key.)*

- **Average JSONB row**: ~1.0–1.5 KB (excluding large base64 `pdf_data_url` fields).
- **Low (500 changes/day)**: ~15–22 MB / 30 days → ~180–270 MB / 365 days.
- **Medium (2,500 changes/day)**: ~75–110 MB / 30 days → ~0.9–1.3 GB / 365 days.
- **High (10,000 changes/day + bulk imports)**: ~300–450 MB / 30 days → ~3.6–5.4 GB / 365 days.
- **Indexes**: B-tree on `(table_name, changed_at DESC)`, `(transaction_id)`, and GIN on `record_identity` (~30–40% additional index overhead).

---

## 17. Supabase Plan Compatibility

- **Free Plan (500 MB DB limit)**: Suitable only for short-term Low scenario; will fill quickly.
- **Pro Plan (8 GB included + auto-scaling disk)**: Fully compatible with Medium/High scenarios and includes daily backups (and optional PITR add-on).

---

## 18. Auth & Storage Protection

- **Auth**: Do **not** attach triggers to `auth.users`. Protect `public.profiles`, `public.roles`, and `public.role_permissions` in `recovery`. Never store passwords, tokens, or session secrets in `recovery.record_history`.
- **Storage (FAT PDFs / Attachments)**: Back up Supabase Storage buckets separately via scheduled `supabase storage` / S3 sync, as database triggers do not back up binary files stored in Storage buckets.

---

## 19. Future Restoration Architecture

- Admin-only **Data Recovery Center** (Phase 7) will:
  1. Query `recovery.record_history` by `table_name`, `record_identity`, or `transaction_id`.
  2. Preview diffs (`old_data` vs `new_data`) and related rows in the same `transaction_id`.
  3. **Validate before restore**: Check unique `serial_number` conflicts, parent FK existence, and whether child modules/controllers/slots were subsequently reassigned elsewhere.
  4. Execute restoration inside a single `BEGIN ... COMMIT` transaction and log to `recovery.restore_history`.

---

## 20. Independent Backup Strategy

- Scheduled daily `pg_dump --format=custom` (covering `public`, `recovery`, and `auth` metadata) encrypted with GPG/age and uploaded to an independent off-site destination (e.g., AWS S3 / Backblaze B2 / Google Cloud Storage).
- **Why**: If the Supabase project itself is deleted or corrupted, both `public` and `recovery` schemas would be lost together.

---

## 21. Phased Implementation Roadmap

- **Phase 0 — Audit & Preparation**: Run read-only size/row-count queries in Supabase SQL Editor. *(Approval checkpoint)*
- **Phase 1 — Independent Backup**: Take and verify a full `pg_dump` backup.
- **Phase 2 — Isolated Staging**: Restore backup to a staging Supabase/Postgres instance.
- **Phase 3 — Recovery Schema Development**: Create `recovery` schema, tables, indexes, and `capture_changes()` in staging.
- **Phase 4 — Baseline & Capture Activation**: Capture `BASELINE` and attach triggers in staging.
- **Phase 5 — Functional & Performance Validation**: Run full test matrix + bulk import benchmark in staging.
- **Phase 6 — Controlled Production Deployment**: Deploy to production during low-traffic window, verify baseline counts.
- **Phase 7 — Future Recovery Interface**: Build Admin Data Recovery Center UI.

---

## 22. Proposed SQL Migration Design (For Review Only — Do Not Execute Yet)

```sql
-- 1. Private schema (not exposed to PostgREST)
CREATE SCHEMA IF NOT EXISTS recovery;
REVOKE ALL ON SCHEMA recovery FROM PUBLIC, anon, authenticated;

-- 2. Centralized history table
CREATE TABLE IF NOT EXISTS recovery.record_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  schema_name text NOT NULL,
  table_name text NOT NULL,
  record_identity jsonb NOT NULL,
  operation text NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE', 'BASELINE')),
  old_data jsonb,
  new_data jsonb,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid,
  database_role text NOT NULL DEFAULT current_user,
  transaction_id bigint NOT NULL DEFAULT txid_current(),
  source text NOT NULL DEFAULT 'trigger'
);

CREATE INDEX IF NOT EXISTS idx_recovery_table_time ON recovery.record_history (table_name, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_recovery_txid ON recovery.record_history (transaction_id);
CREATE INDEX IF NOT EXISTS idx_recovery_identity ON recovery.record_history USING gin (record_identity);

-- 3. Trigger function (SECURITY DEFINER, fixed search_path)
CREATE OR REPLACE FUNCTION recovery.capture_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = recovery, pg_catalog
AS $$
DECLARE
  v_pk jsonb;
  v_uid uuid;
BEGIN
  v_uid := NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
  IF (TG_OP = 'DELETE') THEN
    v_pk := jsonb_build_object('id', OLD.id);
    INSERT INTO recovery.record_history(schema_name, table_name, record_identity, operation, old_data, new_data, changed_by)
    VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_pk, 'DELETE', to_jsonb(OLD), NULL, v_uid);
    RETURN OLD;
  ELSIF (TG_OP = 'UPDATE') THEN
    IF (OLD IS DISTINCT FROM NEW) THEN
      v_pk := jsonb_build_object('id', NEW.id);
      INSERT INTO recovery.record_history(schema_name, table_name, record_identity, operation, old_data, new_data, changed_by)
      VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_pk, 'UPDATE', to_jsonb(OLD), to_jsonb(NEW), v_uid);
    END IF;
    RETURN NEW;
  ELSIF (TG_OP = 'INSERT') THEN
    v_pk := jsonb_build_object('id', NEW.id);
    INSERT INTO recovery.record_history(schema_name, table_name, record_identity, operation, old_data, new_data, changed_by)
    VALUES (TG_TABLE_SCHEMA, TG_TABLE_NAME, v_pk, 'INSERT', NULL, to_jsonb(NEW), v_uid);
    RETURN NEW;
  END IF;
  RETURN NULL;
END;
$$;
```
*(Note: Composite-PK tables like `module_cells` and `rack_packs` will use a dedicated PK extractor or `TG_ARGV`.)*

---

## 23. Testing & Acceptance Matrix

Cover in staging before production:
- Cell creation, Supplier Excel bulk import (1,000+ rows), Cell update/delete.
- Pallet/box operations & container-to-floor transfer.
- Module assembly, testing, Battery Pack assembly, QC, Rack/Cabinet assembly.
- Warehouse receipt/transfer, Sales/dispatch.
- Cascading deletes, multi-table RPCs, transaction rollback (verify `recovery.record_history` also rolls back).
- Unauthorized `anon`/`authenticated` access to `recovery` (must fail with permission denied).
- Existing login & RLS behavior (must remain 100% unchanged).

---

## 24. Production Deployment Strategy

1. Verify Phase 1 external `pg_dump` backup.
2. Execute `CREATE SCHEMA recovery` + tables + `capture_changes()` during low-traffic window.
3. Run `BASELINE` snapshot per table and verify row counts.
4. Attach `AFTER INSERT OR UPDATE OR DELETE` triggers to Tier 1 & Tier 2 tables.
5. Smoke-test one read/write workflow and confirm `recovery.record_history` captures it.

---

## 25. Rollback Strategy

- **Emergency Rollback (Zero Data Loss)**: Run `ALTER TABLE public.<table> DISABLE TRIGGER trg_recovery_capture;` (or `DROP TRIGGER`). Production writes resume immediately without touching `public` tables, RLS, or existing triggers, while preserving all already-captured `recovery.record_history` rows.

---

## 26. Known Limitations & Unresolved Risks

- Live `pg_database_size()` and exact row counts were not accessible via the anon key and must be checked in Supabase SQL Editor.
- `TRUNCATE` and `DROP TABLE` bypass row-level triggers (mitigated by external `pg_dump` backups).
- Privileged `postgres`/`service_role` access can bypass or drop `recovery`.

---

## 27. Final Recommendation & Approval Requirements

**Recommended Path**: Proceed with **Option D (Hybrid: Private `recovery` JSONB Schema + External `pg_dump` Backups)**.

**Next Step**: Please review this plan. Once you approve, we will begin **Phase 0 & Phase 1** (verifying live table sizes in Supabase SQL Editor and taking an independent backup) before any staging or production changes.
