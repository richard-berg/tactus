-- #52. Replacing 0079's function in place preserves its owner and EXECUTE grants.
CREATE OR REPLACE FUNCTION public.tactus_purge_org_history(p_org uuid, p_keep_tables text[])
RETURNS TABLE (events_deleted bigint, audit_deleted bigint)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  replay record;
  start_event uuid;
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

  -- import_run_active_idx permits only one active run. The commit job holds
  -- its row lock throughout the wipe. The caller cannot choose event IDs.
  SELECT id, started_by, started_at INTO replay FROM public.import_run
    WHERE org_id = p_org AND status = 'committing' AND mode = 'replay'
      AND wipe AND wiped_at IS NULL
      AND pg_catalog.current_setting('tactus.actor_kind', true) = 'system'
      AND pg_catalog.current_setting('tactus.actor_purpose', true) = 'job.import.commit';
  IF FOUND THEN
    -- Require a single candidate. The trigger records both insert transaction
    -- IDs independently of the event, so a later copy cannot stand in for it.
    SELECT CASE WHEN count(*) OVER () = 1
                     AND e.xact_id = run_insert.xact_id
                     AND e.xact_id = event_insert.xact_id THEN e.id END
      INTO start_event
      FROM public.domain_event e
      JOIN public.audit_log run_insert ON run_insert.org_id = e.org_id
        AND run_insert.table_name = 'import_run' AND run_insert.op = 'insert'
        AND run_insert.row_id = replay.id
      JOIN public.audit_log event_insert ON event_insert.org_id = e.org_id
        AND event_insert.table_name = 'domain_event' AND event_insert.op = 'insert'
        AND event_insert.row_id = e.id
      WHERE e.org_id = p_org AND e.type = 'import.run_started'
        AND e.command = 'import.start_run' AND e.actor_kind = 'person'
        AND e.actor_id = replay.started_by AND e.occurred_at = replay.started_at
        AND e.payload = pg_catalog.jsonb_build_object('runId', replay.id, 'mode', 'replay', 'wipe', true);
    IF start_event IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'check_violation', CONSTRAINT = 'import_wipe_start_event',
        MESSAGE = 'tactus_purge: expected one original import start event';
    END IF;
  END IF;

  DELETE FROM public.domain_event WHERE org_id = p_org AND id IS DISTINCT FROM start_event;
  GET DIAGNOSTICS events_deleted = ROW_COUNT;
  PERFORM pg_catalog.set_config('tactus.purge_org', p_org::text, true);
  DELETE FROM public.audit_log
    WHERE org_id = p_org AND NOT (table_name = ANY(p_keep_tables));
  GET DIAGNOSTICS audit_deleted = ROW_COUNT;
  PERFORM pg_catalog.set_config('tactus.purge_org', '', true);
  RETURN NEXT;
END
$$;
