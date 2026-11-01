-- The command layer (#28, ADR-022). See "Domain events" in packages/db/README.md.

-- The current command's instant, from tactus.now. It accepts exactly the canonical form
-- tactus_audit() accepts (encodeInstant()'s UTC text), so it never reads the database clock.
-- Called only from SECURITY DEFINER functions the migrator owns (#30's link trigger, #114's
-- tactus_enqueue_job()); nobody else may execute it.
CREATE FUNCTION public.tactus_now() RETURNS pg_catalog.timestamptz
  LANGUAGE plpgsql STABLE SET search_path = ''
  AS $$
DECLARE
  now_text pg_catalog.text := NULLIF(pg_catalog.current_setting('tactus.now', true), '');
  at pg_catalog.timestamptz;
  ms pg_catalog.numeric;
BEGIN
  IF now_text IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_now: tactus.now is not set';
  END IF;
  IF now_text !~ '^[0-9]{4,5}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}\+00$'
     OR NOT pg_catalog.pg_input_is_valid(now_text, 'timestamptz') THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_now: tactus.now is malformed';
  END IF;
  at := now_text::pg_catalog.timestamptz;
  ms := pg_catalog.floor(pg_catalog.extract('epoch', at) * 1000);
  IF ms < 0 OR ms > 281474976710655 THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_now: tactus.now is malformed';
  END IF;
  RETURN at;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tactus_now() FROM PUBLIC;
--> statement-breakpoint
-- These lists mirror EVENT_SOURCES (@tactus/domain) and ACTOR_KINDS (@tactus/db). Drizzle Kit can't
-- inline bound values into a CHECK, so they live here; checkCommandLayer() reports any drift, and a
-- task that widens a list adds a migration that replaces its constraint.
ALTER TABLE public.domain_event ADD CONSTRAINT domain_event_source_check
  CHECK (source IN ('admin', 'self', 'rsvp', 'form', 'automation', 'import', 'system'));
--> statement-breakpoint
ALTER TABLE public.domain_event ADD CONSTRAINT domain_event_actor_kind_check
  CHECK (actor_kind IN ('person', 'service_account', 'credential', 'anonymous'));