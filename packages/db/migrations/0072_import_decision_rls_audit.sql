CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.import_decision
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.import_decision
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.import_decision FORCE ROW LEVEL SECURITY;
