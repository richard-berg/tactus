-- Time-ranged facts (#29, ADR-022). See "Time-ranged facts" in packages/db/README.md.

-- Exclusion constraints on (org_id, <uuid keys>, valid_during) need btree_gist's operator classes for
-- the uuid columns, on every supported Postgres version (C6). It's a trusted extension, so the
-- migrator, which owns the database, can install it. It creates no tables or roles.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
-- The only change a fact allows is closing its open range: [from,) to [from,to). Any other update
-- raises; DELETE is the correction path, and the audit trail keeps the row. SECURITY INVOKER: it
-- needs no privileges. Messages never include values.
CREATE FUNCTION public.tactus_fact_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - 'valid_during') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'valid_during') THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_fact: only valid_during may change, and only by closing an open range';
  END IF;
  IF NEW.valid_during IS DISTINCT FROM OLD.valid_during THEN
    IF NOT pg_catalog.upper_inf(OLD.valid_during) THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_fact: a closed fact can''t change; delete it to correct it';
    END IF;
    IF pg_catalog.lower(NEW.valid_during) IS DISTINCT FROM pg_catalog.lower(OLD.valid_during) THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_fact: a fact''s start can''t change';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Trigger firing doesn't check EXECUTE, so nobody needs it.
REVOKE ALL ON FUNCTION public.tactus_fact_guard() FROM PUBLIC;