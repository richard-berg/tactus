-- Only the migrator can use the audit marker. The app has no direct DELETE.
-- wipeOrgData checks retained child rows for cascading parents and locks
-- those children before any mutation. This function touches only history.
GRANT DELETE ON public.audit_log TO tactus_migrator;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.tactus_audit_immutable() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW' AND TG_TABLE_SCHEMA = 'public'
     AND TG_TABLE_NAME = 'audit_log' AND current_user = 'tactus_migrator' THEN
    IF OLD.org_id::text = pg_catalog.current_setting('tactus.purge_org', true)
       AND OLD.org_id = public.tactus_org_id() THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_TABLE_NAME IN ('audit_log', 'global_audit_log') THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: audit rows are append-only';
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'raise_exception',
    MESSAGE = 'tactus_audit: TRUNCATE would bypass the audit trail; delete the rows instead';
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.tactus_purge_org_history(p_org uuid, p_keep_tables text[])
RETURNS TABLE (events_deleted bigint, audit_deleted bigint)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF p_org IS NULL OR p_org IS DISTINCT FROM public.tactus_org_id() THEN
    RAISE EXCEPTION 'tactus_purge: tenant mismatch';
  END IF;
  PERFORM 1 FROM public.org WHERE id = p_org AND status = 'evaluation' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tactus_purge: expected an evaluation org';
  END IF;
  IF p_keep_tables IS NULL OR pg_catalog.array_position(p_keep_tables, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'tactus_purge: invalid keep list';
  END IF;

  DELETE FROM public.domain_event WHERE org_id = p_org;
  GET DIAGNOSTICS events_deleted = ROW_COUNT;
  PERFORM pg_catalog.set_config('tactus.purge_org', p_org::text, true);
  DELETE FROM public.audit_log
    WHERE org_id = p_org AND NOT (table_name = ANY(p_keep_tables));
  GET DIAGNOSTICS audit_deleted = ROW_COUNT;
  PERFORM pg_catalog.set_config('tactus.purge_org', '', true);
  RETURN NEXT;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tactus_purge_org_history(uuid, text[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.tactus_purge_org_history(uuid, text[]) TO tactus_app;
