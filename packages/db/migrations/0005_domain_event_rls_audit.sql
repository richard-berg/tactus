-- The domain event log (#28, ADR-022): the per-table audit recipe ("Adding a table" in
-- packages/db/README.md), plus append-only for the app. #21's default privileges granted tactus_app
-- SELECT, INSERT, UPDATE, DELETE; events are only ever appended. Purges run as the migrator.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.domain_event
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit();
--> statement-breakpoint
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON public.domain_event
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
ALTER TABLE public.domain_event FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON public.domain_event FROM tactus_app;