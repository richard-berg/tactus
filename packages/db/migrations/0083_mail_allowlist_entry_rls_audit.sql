CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.mail_allowlist_entry
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.mail_allowlist_entry
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.mail_allowlist_entry FORCE ROW LEVEL SECURITY;
