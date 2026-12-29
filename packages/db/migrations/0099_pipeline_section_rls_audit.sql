CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.pipeline_section
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.pipeline_section
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.pipeline_section FORCE ROW LEVEL SECURITY;
