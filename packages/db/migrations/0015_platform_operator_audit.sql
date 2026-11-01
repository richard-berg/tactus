-- platform_operator (#30): the per-table audit recipe ("Adding a table" in packages/db/README.md).
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.platform_operator
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.platform_operator
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
