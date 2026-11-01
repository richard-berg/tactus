-- Taxonomy constraints (#35) that Drizzle can't express. See "Taxonomy" in packages/db/README.md.
-- group_membership, position_holder, and role_assignment are time-ranged facts (#29): the recipe from
-- "Time-ranged facts" in packages/db/README.md (invariant 3). role_assignment's key uses scope_key, a
-- NOT NULL generated column, because the coverage check requires NOT NULL key columns.
-- role_assignment.scope_key is a stored generated column. In a BEFORE trigger NEW's generated
-- columns aren't computed yet, so the guard (0007_time_ranged_facts) would see them change on every
-- update. It now leaves them out of the comparison; they're derived from the columns it still
-- compares. Otherwise unchanged: SECURITY INVOKER, an empty search_path, the same literal messages,
-- and CREATE OR REPLACE keeps the revoked EXECUTE.
CREATE OR REPLACE FUNCTION public.tactus_fact_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
DECLARE
  ignored text[];
BEGIN
  SELECT pg_catalog.array_agg(a.attname::text) INTO ignored
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = TG_RELID AND a.attgenerated <> '' AND NOT a.attisdropped;
  ignored := pg_catalog.array_append(COALESCE(ignored, '{}'::text[]), 'valid_during');
  IF (pg_catalog.to_jsonb(NEW) - ignored) IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - ignored) THEN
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
ALTER TABLE public.group_membership ADD CONSTRAINT group_membership_valid_during_check CHECK (
  NOT isempty(valid_during) AND NOT lower_inf(valid_during)
  AND lower_inc(valid_during) AND NOT upper_inc(valid_during));
--> statement-breakpoint
ALTER TABLE public.group_membership ADD CONSTRAINT group_membership_no_overlap
  EXCLUDE USING gist (org_id WITH =, group_id WITH =, org_person_id WITH =, valid_during WITH &&);
--> statement-breakpoint
CREATE TRIGGER fact_guard BEFORE UPDATE ON public.group_membership
  FOR EACH ROW EXECUTE FUNCTION public.tactus_fact_guard();
--> statement-breakpoint
ALTER TABLE public.position_holder ADD CONSTRAINT position_holder_valid_during_check CHECK (
  NOT isempty(valid_during) AND NOT lower_inf(valid_during)
  AND lower_inc(valid_during) AND NOT upper_inc(valid_during));
--> statement-breakpoint
ALTER TABLE public.position_holder ADD CONSTRAINT position_holder_no_overlap
  EXCLUDE USING gist (org_id WITH =, position_id WITH =, org_person_id WITH =, valid_during WITH &&);
--> statement-breakpoint
CREATE TRIGGER fact_guard BEFORE UPDATE ON public.position_holder
  FOR EACH ROW EXECUTE FUNCTION public.tactus_fact_guard();
--> statement-breakpoint
ALTER TABLE public.role_assignment ADD CONSTRAINT role_assignment_valid_during_check CHECK (
  NOT isempty(valid_during) AND NOT lower_inf(valid_during)
  AND lower_inc(valid_during) AND NOT upper_inc(valid_during));
--> statement-breakpoint
ALTER TABLE public.role_assignment ADD CONSTRAINT role_assignment_no_overlap
  EXCLUDE USING gist (org_id WITH =, org_person_id WITH =, role WITH =, scope_key WITH =, valid_during WITH &&);
--> statement-breakpoint
CREATE TRIGGER fact_guard BEFORE UPDATE ON public.role_assignment
  FOR EACH ROW EXECUTE FUNCTION public.tactus_fact_guard();
