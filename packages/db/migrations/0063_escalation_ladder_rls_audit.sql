CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.escalation_ladder
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.escalation_ladder
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.escalation_ladder FORCE ROW LEVEL SECURITY;