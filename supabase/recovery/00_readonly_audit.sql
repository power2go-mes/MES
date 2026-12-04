-- Consolidated Read-Only Audit Query for Supabase SQL Editor
-- Run this once and share the output before applying the recovery migration.

WITH pk_info AS (
  SELECT
    tc.table_schema,
    tc.table_name,
    array_agg(kcu.column_name::text ORDER BY kcu.ordinal_position) AS pk_columns
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu
    ON tc.constraint_name = kcu.constraint_name
   AND tc.table_schema = kcu.table_schema
  WHERE tc.constraint_type = 'PRIMARY KEY'
    AND tc.table_schema = 'public'
  GROUP BY tc.table_schema, tc.table_name
),
trig_info AS (
  SELECT
    event_object_table AS table_name,
    string_agg(trigger_name, ', ' ORDER BY trigger_name) AS existing_triggers
  FROM information_schema.triggers
  WHERE trigger_schema = 'public'
  GROUP BY event_object_table
)
SELECT
  pg_size_pretty(pg_database_size(current_database())) AS total_db_size,
  c.relname AS table_name,
  COALESCE(p.pk_columns, ARRAY[]::text[]) AS pk_columns,
  c.reltuples::bigint AS approx_rows,
  pg_size_pretty(pg_total_relation_size(c.oid)) AS total_table_size,
  COALESCE(t.existing_triggers, '') AS existing_triggers
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pk_info p ON p.table_name = c.relname
LEFT JOIN trig_info t ON t.table_name = c.relname
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p')
ORDER BY pg_total_relation_size(c.oid) DESC, c.relname;
