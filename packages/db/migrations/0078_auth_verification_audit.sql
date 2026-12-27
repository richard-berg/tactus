-- auth_verification (#71) uses the standard global-table audit triggers.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.auth_verification
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.auth_verification
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
