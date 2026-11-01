-- Guarded job enqueueing (#114, ADR-005, C4). See "Jobs" in packages/db/README.md.
-- migrate() installs graphile-worker's schema (graphile_worker, owned by tactus_migrator) before
-- these migrations run, and tactus_app has no privileges in it. graphile-worker's add_job() needs
-- its owner's privileges, so this SECURITY DEFINER wrapper is the app's one door into the queue.
-- It's called only by tx.enqueue() in @tactus/commands, inside a command's transaction, so a job
-- exists exactly when the change that caused it commits. Messages never include values.
CREATE FUNCTION public.tactus_enqueue_job(
  task pg_catalog.text,
  payload pg_catalog.jsonb,
  run_at pg_catalog.timestamptz,
  job_key pg_catalog.text,
  job_key_mode pg_catalog.text,
  queue_name pg_catalog.text,
  max_attempts pg_catalog.int2,
  priority pg_catalog.int2
) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  -- The command's instant; raises unless tactus.now is set, so jobs are enqueued only by commands.
  command_now pg_catalog.timestamptz := public.tactus_now();
BEGIN
  -- TASK_NAME_PATTERN in @tactus/commands.
  IF task IS NULL OR pg_catalog.length(task) > 128
     OR task !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_enqueue_job: the task name is malformed';
  END IF;
  IF payload IS NULL OR pg_catalog.jsonb_typeof(payload) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_enqueue_job: the payload must be a JSON object';
  END IF;
  IF job_key_mode IS NOT NULL
     AND job_key_mode NOT IN ('replace', 'preserve_run_at', 'unsafe_dedupe') THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_enqueue_job: the job key mode is not known';
  END IF;
  -- run_at defaults to the app's instant, never the database clock.
  PERFORM graphile_worker.add_job(
    task,
    payload::pg_catalog.json,
    queue_name,
    COALESCE(run_at, command_now),
    COALESCE(max_attempts, 25)::pg_catalog.int4,
    job_key,
    COALESCE(priority, 0)::pg_catalog.int4,
    NULL::pg_catalog.text[],
    COALESCE(job_key_mode, 'replace'));
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tactus_enqueue_job(pg_catalog.text, pg_catalog.jsonb,
  pg_catalog.timestamptz, pg_catalog.text, pg_catalog.text, pg_catalog.text, pg_catalog.int2,
  pg_catalog.int2) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.tactus_enqueue_job(pg_catalog.text, pg_catalog.jsonb,
  pg_catalog.timestamptz, pg_catalog.text, pg_catalog.text, pg_catalog.text, pg_catalog.int2,
  pg_catalog.int2) TO tactus_app;