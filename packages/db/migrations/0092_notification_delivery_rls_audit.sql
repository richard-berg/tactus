CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.notification_delivery
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.notification_delivery
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.notification_delivery FORCE ROW LEVEL SECURITY;
