CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.message_template
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.message_template
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.message_template FORCE ROW LEVEL SECURITY;
