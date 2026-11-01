-- Row-level security framework (#21, ADR-021). See "Row-level security" in packages/db/README.md.
-- Run bootstrapRoles() before this migration: it names tactus_migrator and tactus_app.

-- The tenant for the current transaction, or NULL when none is set, so every tenant_isolation
-- policy fails closed. A custom setting that has been set once reads as '' (not NULL) after its
-- transaction ends; nullif() turns that into NULL too, instead of failing the uuid cast.
CREATE FUNCTION tactus_org_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('tactus.org_id', true), '')::uuid $$;
--> statement-breakpoint
-- Tables the migrator creates are readable and writable by the app role, and nothing more:
-- never TRUNCATE (which ignores RLS), REFERENCES, or TRIGGER.
ALTER DEFAULT PRIVILEGES FOR ROLE tactus_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tactus_app;
--> statement-breakpoint
-- PG15+ already omits this, but databases upgraded from older versions keep the old ACL.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
--> statement-breakpoint
-- A REVOKE by a non-owner only warns. In an upgraded database the bootstrap superuser may still own
-- public, so fail rather than leave tactus_app able to create objects there.
DO $$
BEGIN
  IF has_schema_privilege('tactus_app', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'tactus_app can still CREATE in schema public; make pg_database_owner or tactus_migrator own it, then migrate again';
  END IF;
END
$$;
