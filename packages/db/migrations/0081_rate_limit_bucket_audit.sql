CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.rate_limit_bucket
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.rate_limit_bucket
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
