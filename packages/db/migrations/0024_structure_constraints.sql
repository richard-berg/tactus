-- Structure constraints (#31) that Drizzle can't express. See "Structure" in packages/db/README.md.

-- Invariant 13: seasons don't overlap within an org. The dates are inclusive, so adjacent seasons
-- (one ends 08-31, the next starts 09-01) don't overlap. btree_gist (0007) supplies uuid's `=`.
ALTER TABLE public.season ADD CONSTRAINT season_no_overlap
  EXCLUDE USING gist (org_id WITH =, daterange(starts_on, ends_on, '[]') WITH &&);
--> statement-breakpoint
-- section_assignment is a time-ranged fact (#29): the recipe from "Time-ranged facts" in
-- packages/db/README.md, keyed by (org_person_id, ensemble_id) (invariant 3).
ALTER TABLE public.section_assignment ADD CONSTRAINT section_assignment_valid_during_check CHECK (
  NOT isempty(valid_during) AND NOT lower_inf(valid_during)
  AND lower_inc(valid_during) AND NOT upper_inc(valid_during));
--> statement-breakpoint
ALTER TABLE public.section_assignment ADD CONSTRAINT section_assignment_no_overlap
  EXCLUDE USING gist (org_id WITH =, org_person_id WITH =, ensemble_id WITH =, valid_during WITH &&);
--> statement-breakpoint
CREATE TRIGGER fact_guard BEFORE UPDATE ON public.section_assignment
  FOR EACH ROW EXECUTE FUNCTION public.tactus_fact_guard();
--> statement-breakpoint
-- Invariant 45: the section hierarchy has no cycles. (Its other half, the same ensemble, is the
-- composite foreign keys.) A new parent can't be the section itself (section_parent_check, 23514) or
-- one of its descendants (this trigger, P0001). It first locks the ensemble row, so two concurrent
-- re-parentings in one ensemble (A under B, B under A) run one after the other, and the second sees
-- the first's change. SECURITY INVOKER: it reads only what the caller's tenant can see. Messages
-- never include values.
CREATE FUNCTION public.tactus_section_no_cycle() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
  AS $$
BEGIN
  IF NEW.parent_section_id IS NULL OR NEW.parent_section_id = NEW.id
     OR (TG_OP = 'UPDATE' AND NEW.parent_section_id IS NOT DISTINCT FROM OLD.parent_section_id) THEN
    RETURN NEW;
  END IF;
  PERFORM FROM public.ensemble e
    WHERE e.org_id = NEW.org_id AND e.id = NEW.ensemble_id
    FOR NO KEY UPDATE;
  IF EXISTS (
    WITH RECURSIVE ancestor (id, parent_section_id) AS (
      SELECT s.id, s.parent_section_id FROM public.section s
        WHERE s.org_id = NEW.org_id AND s.id = NEW.parent_section_id
      UNION
      SELECT s.id, s.parent_section_id FROM public.section s
        JOIN ancestor a ON s.org_id = NEW.org_id AND s.id = a.parent_section_id
    )
    SELECT FROM ancestor WHERE ancestor.id = NEW.id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_section: hierarchy cycle';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Trigger firing doesn't check EXECUTE, so nobody needs it.
REVOKE ALL ON FUNCTION public.tactus_section_no_cycle() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER section_no_cycle BEFORE INSERT OR UPDATE OF parent_section_id ON public.section
  FOR EACH ROW EXECUTE FUNCTION public.tactus_section_no_cycle();