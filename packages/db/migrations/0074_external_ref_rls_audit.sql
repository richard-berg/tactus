CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.external_ref
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.external_ref
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.external_ref FORCE ROW LEVEL SECURITY;
