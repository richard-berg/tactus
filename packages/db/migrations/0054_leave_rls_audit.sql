-- leave (#117): the per-table audit recipe and FORCE ("Adding a table" in packages/db/README.md).
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.leave
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.leave
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.leave FORCE ROW LEVEL SECURITY;
