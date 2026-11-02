-- Leave constraints (#117) that Drizzle can't express. See "Leave" in packages/db/README.md.

-- Invariant 46 (NEW-34-leave-1, K11): at most one requested or approved leave covers any date for a
-- person (decision 3), so each leave mark comes from exactly one leave. The dates are inclusive, so
-- adjacent leaves (one ends 11-09, the next starts 11-10) don't overlap. Denied and withdrawn leaves
-- don't count. btree_gist (0007) supplies uuid's `=`.
ALTER TABLE public.leave ADD CONSTRAINT leave_active_no_overlap
  EXCLUDE USING gist (org_id WITH =, org_person_id WITH =, daterange(starts_on, ends_on, '[]') WITH &&)
  WHERE (status IN ('requested', 'approved'));
