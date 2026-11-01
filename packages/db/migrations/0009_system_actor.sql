-- The system actor (#114, C5). See "Audit trail" in packages/db/README.md.
-- 0008_system_actor_columns (generated) added actor_purpose to audit_log, global_audit_log, and
-- domain_event, and widened the audit tables' actor_kind checks. This widens domain_event's (which
-- lives in 0006 because Drizzle Kit can't inline the list), and replaces tactus_audit() with #27's
-- body plus a system branch that records tactus.actor_purpose.
ALTER TABLE public.domain_event DROP CONSTRAINT domain_event_actor_kind_check;
--> statement-breakpoint
ALTER TABLE public.domain_event ADD CONSTRAINT domain_event_actor_kind_check
  CHECK (actor_kind IN ('person', 'service_account', 'credential', 'anonymous', 'system'));
--> statement-breakpoint
-- CREATE OR REPLACE keeps the owner (tactus_migrator) and the ACL (#27 revoked EXECUTE from PUBLIC).
CREATE OR REPLACE FUNCTION public.tactus_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  now_text pg_catalog.text := NULLIF(pg_catalog.current_setting('tactus.now', true), '');
  actor_kind pg_catalog.text := NULLIF(pg_catalog.current_setting('tactus.actor_kind', true), '');
  actor_id pg_catalog.text := NULLIF(pg_catalog.current_setting('tactus.actor_id', true), '');
  actor_purpose pg_catalog.text :=
    NULLIF(pg_catalog.current_setting('tactus.actor_purpose', true), '');
  request_id pg_catalog.text := NULLIF(pg_catalog.current_setting('tactus.request_id', true), '');
  seq_text pg_catalog.text := NULLIF(pg_catalog.current_setting('tactus.audit_seq', true), '');
  recorded_at pg_catalog.timestamptz;
  ms pg_catalog.numeric;
  xact_id pg_catalog.int8 := pg_catalog.pg_current_xact_id()::pg_catalog.text::pg_catalog.int8;
  xact_seq pg_catalog.int4 := 1;
  old_row pg_catalog.jsonb;
  new_row pg_catalog.jsonb;
  subject pg_catalog.jsonb;
  changed pg_catalog.text[];
BEGIN
  -- Decision 4: fail closed on unattributed writes.
  IF now_text IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: tactus.now is not set';
  END IF;
  -- Only encodeInstant()'s canonical UTC form. A plain cast would also accept special values
  -- such as 'now', which reads the database clock, and 'infinity'.
  IF now_text !~ '^[0-9]{4,5}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}\+00$'
     OR NOT pg_catalog.pg_input_is_valid(now_text, 'timestamptz') THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: tactus.now is malformed';
  END IF;
  recorded_at := now_text::pg_catalog.timestamptz;
  ms := pg_catalog.floor(pg_catalog.extract('epoch', recorded_at) * 1000);
  IF ms < 0 OR ms > 281474976710655 THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: tactus.now is malformed';
  END IF;

  -- #114: only a system actor carries a purpose, so a bug can't write a half-system row.
  IF actor_purpose IS NOT NULL AND actor_kind IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: tactus.actor_purpose must be unset unless the actor is system';
  END IF;

  IF actor_kind IS NULL THEN
    IF actor_id IS NOT NULL OR session_user <> 'tactus_migrator' THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_audit: tactus.actor_kind is not set';
    END IF;
  ELSIF actor_kind = 'anonymous' THEN
    IF actor_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_audit: tactus.actor_id must be unset for an anonymous actor';
    END IF;
    IF request_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_audit: tactus.request_id is not set; an anonymous actor needs one';
    END IF;
  ELSIF actor_kind = 'system' THEN
    IF actor_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_audit: tactus.actor_id must be unset for a system actor';
    END IF;
    IF request_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_audit: tactus.request_id is not set; a system actor needs one';
    END IF;
    IF actor_purpose IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_audit: tactus.actor_purpose is not set; a system actor needs one';
    END IF;
    -- SYSTEM_PURPOSE_PATTERN and MAX_SYSTEM_PURPOSE_LENGTH in @tactus/db.
    IF pg_catalog.length(actor_purpose) > 64
       OR actor_purpose !~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$' THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_audit: tactus.actor_purpose is malformed';
    END IF;
  ELSIF actor_kind NOT IN ('person', 'service_account', 'credential') THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: tactus.actor_kind is not a known actor kind';
  ELSIF actor_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: tactus.actor_id is not set';
  ELSIF NOT pg_catalog.pg_input_is_valid(actor_id, 'uuid') THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: tactus.actor_id is malformed';
  END IF;
  IF request_id IS NOT NULL AND NOT pg_catalog.pg_input_is_valid(request_id, 'uuid') THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: tactus.request_id is malformed';
  END IF;

  IF TG_OP = 'INSERT' THEN
    new_row := pg_catalog.to_jsonb(NEW);
  ELSIF TG_OP = 'UPDATE' THEN
    old_row := pg_catalog.to_jsonb(OLD);
    new_row := pg_catalog.to_jsonb(NEW);
    IF old_row = new_row THEN
      RETURN NULL;
    END IF;
    changed := ARRAY(
      SELECT k.key FROM pg_catalog.jsonb_each(new_row) AS k(key, value)
      WHERE k.value IS DISTINCT FROM old_row -> k.key
      ORDER BY k.key COLLATE pg_catalog."C");
  ELSE
    old_row := pg_catalog.to_jsonb(OLD);
  END IF;
  subject := COALESCE(new_row, old_row);
  IF subject ->> 'id' IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = pg_catalog.format('tactus_audit: %s rows need an id', TG_TABLE_NAME);
  END IF;

  -- The write order within the transaction. The setting holds '<xact_id>:<seq>', so a value
  -- left over from another transaction, or set for the whole session, starts again at 1.
  IF seq_text IS NOT NULL
     AND pg_catalog.split_part(seq_text, ':', 1) = xact_id::pg_catalog.text THEN
    IF NOT pg_catalog.pg_input_is_valid(pg_catalog.split_part(seq_text, ':', 2), 'int4') THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_audit: tactus.audit_seq is malformed';
    END IF;
    xact_seq := pg_catalog.split_part(seq_text, ':', 2)::pg_catalog.int4 + 1;
  END IF;
  PERFORM pg_catalog.set_config(
    'tactus.audit_seq', xact_id::pg_catalog.text || ':' || xact_seq::pg_catalog.text, true);

  IF subject ? 'org_id' THEN
    INSERT INTO public.audit_log (org_id, id, table_name, row_id, op, old_row, new_row,
      changed_columns, actor_kind, actor_id, actor_purpose, request_id, db_role, xact_id,
      xact_seq, recorded_at)
    VALUES ((subject ->> 'org_id')::pg_catalog.uuid, public.tactus_uuidv7(recorded_at),
      TG_TABLE_NAME, (subject ->> 'id')::pg_catalog.uuid, pg_catalog.lower(TG_OP), old_row,
      new_row, changed, actor_kind, actor_id::pg_catalog.uuid, actor_purpose,
      request_id::pg_catalog.uuid, session_user, xact_id, xact_seq, recorded_at);
  ELSE
    INSERT INTO public.global_audit_log (id, table_name, row_id, op, old_row, new_row,
      changed_columns, actor_kind, actor_id, actor_purpose, request_id, db_role, xact_id,
      xact_seq, recorded_at)
    VALUES (public.tactus_uuidv7(recorded_at), TG_TABLE_NAME, (subject ->> 'id')::pg_catalog.uuid,
      pg_catalog.lower(TG_OP), old_row, new_row, changed, actor_kind, actor_id::pg_catalog.uuid,
      actor_purpose, request_id::pg_catalog.uuid, session_user, xact_id, xact_seq, recorded_at);
  END IF;
  RETURN NULL;
END
$$;
