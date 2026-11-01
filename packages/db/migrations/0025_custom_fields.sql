-- Custom fields (#116). See "Custom fields" in packages/db/README.md.

-- customIndex() builds GIN indexes on (org_id, custom jsonb_path_ops). checkSchema() requires every
-- tenant index to lead with org_id, and GIN needs btree_gin's operator classes for the uuid column.
-- It's a trusted extension (PG13+, available on Cloud SQL), so the migrator, which owns the database,
-- can install it. It creates no tables or roles.
CREATE EXTENSION IF NOT EXISTS btree_gin;
