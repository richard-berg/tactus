-- org_person (#30): the per-table audit recipe and FORCE ("Adding a table" in packages/db/README.md).
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.org_person
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.org_person
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.org_person FORCE ROW LEVEL SECURITY;
