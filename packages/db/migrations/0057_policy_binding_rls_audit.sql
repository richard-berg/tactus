CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.policy_binding
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.policy_binding
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.policy_binding FORCE ROW LEVEL SECURITY;