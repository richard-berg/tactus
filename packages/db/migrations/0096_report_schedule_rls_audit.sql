CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.report_schedule
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.report_schedule
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.report_schedule FORCE ROW LEVEL SECURITY;
