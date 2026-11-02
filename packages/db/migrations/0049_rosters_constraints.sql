-- Rosters constraints (#33) that Drizzle can't express. See "Rosters" in packages/db/README.md.

-- roster_entry is a time-ranged fact (#29): the recipe from "Time-ranged facts" in
-- packages/db/README.md, keyed by (org_person_id, production_id) (invariant 3).
ALTER TABLE public.roster_entry ADD CONSTRAINT roster_entry_valid_during_check CHECK (
  NOT isempty(valid_during) AND NOT lower_inf(valid_during)
  AND lower_inc(valid_during) AND NOT upper_inc(valid_during));
--> statement-breakpoint
ALTER TABLE public.roster_entry ADD CONSTRAINT roster_entry_no_overlap
  EXCLUDE USING gist (org_id WITH =, org_person_id WITH =, production_id WITH =, valid_during WITH &&);
--> statement-breakpoint
CREATE TRIGGER fact_guard BEFORE UPDATE ON public.roster_entry
  FOR EACH ROW EXECUTE FUNCTION public.tactus_fact_guard();
