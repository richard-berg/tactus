-- group_membership (#35): the per-table audit recipe and FORCE ("Adding a table" in packages/db/README.md).
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.group_membership
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.group_membership
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.group_membership FORCE ROW LEVEL SECURITY;
