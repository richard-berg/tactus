CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.audience_refresh
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.audience_refresh
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.audience_refresh FORCE ROW LEVEL SECURITY;
