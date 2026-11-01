-- Append-only audit trail (#27, ADR-022). See "Audit trail" in packages/db/README.md.
-- 0002_audit_tables (generated) created audit_log and global_audit_log; #21's default privileges
-- granted tactus_app SELECT, INSERT, UPDATE, DELETE on both. This narrows them, adds the trigger
-- functions and the append-only guards, and forces RLS on audit_log.

-- An RFC 9562 UUIDv7 for the instant `at`, like uuidv7() in @tactus/db: 48 bits of Unix
-- milliseconds, then 74 bits from gen_random_uuid() (a CSPRNG). No counter, no database clock.
CREATE FUNCTION public.tactus_uuidv7(at pg_catalog.timestamptz) RETURNS pg_catalog.uuid
  LANGUAGE plpgsql VOLATILE SET search_path = ''
  AS $$
DECLARE
  ms pg_catalog.int8;
  bytes pg_catalog.bytea;
BEGIN
  IF at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_uuidv7: the instant is null';
  END IF;
  -- extract() is exact numeric; date_part() is a double and can round across a millisecond.
  ms := pg_catalog.floor(pg_catalog.extract('epoch', at) * 1000)::pg_catalog.int8;
  IF ms < 0 OR ms > 281474976710655 THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_uuidv7: the instant is outside the 48-bit millisecond range';
  END IF;
  bytes := pg_catalog.overlay(
    pg_catalog.uuid_send(pg_catalog.gen_random_uuid()),
    pg_catalog.substring(pg_catalog.int8send(ms), 3, 6), 1, 6);
  bytes := pg_catalog.set_byte(bytes, 6, (pg_catalog.get_byte(bytes, 6) & 15) | 112);
  bytes := pg_catalog.set_byte(bytes, 8, (pg_catalog.get_byte(bytes, 8) & 63) | 128);
  RETURN pg_catalog.encode(bytes, 'hex')::pg_catalog.uuid;
END
$$;
--> statement-breakpoint
-- Writes one audit row per inserted, updated, or deleted row, in the writer's transaction.
-- SECURITY DEFINER, so it runs as tactus_migrator, which owns it and can insert into the audit
-- tables; tactus_app can't. Error messages name the setting at fault and never include values.
CREATE FUNCTION public.tactus_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
DECLARE
  now_text pg_catalog.text := NULLIF(pg_catalog.current_setting('tactus.now', true), '');
  actor_kind pg_catalog.text := NULLIF(pg_catalog.current_setting('tactus.actor_kind', true), '');
  actor_id pg_catalog.text := NULLIF(pg_catalog.current_setting('tactus.actor_id', true), '');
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
      changed_columns, actor_kind, actor_id, request_id, db_role, xact_id, xact_seq, recorded_at)
    VALUES ((subject ->> 'org_id')::pg_catalog.uuid, public.tactus_uuidv7(recorded_at),
      TG_TABLE_NAME, (subject ->> 'id')::pg_catalog.uuid, pg_catalog.lower(TG_OP), old_row,
      new_row, changed, actor_kind, actor_id::pg_catalog.uuid, request_id::pg_catalog.uuid,
      session_user, xact_id, xact_seq, recorded_at);
  ELSE
    INSERT INTO public.global_audit_log (id, table_name, row_id, op, old_row, new_row,
      changed_columns, actor_kind, actor_id, request_id, db_role, xact_id, xact_seq, recorded_at)
    VALUES (public.tactus_uuidv7(recorded_at), TG_TABLE_NAME, (subject ->> 'id')::pg_catalog.uuid,
      pg_catalog.lower(TG_OP), old_row, new_row, changed, actor_kind, actor_id::pg_catalog.uuid,
      request_id::pg_catalog.uuid, session_user, xact_id, xact_seq, recorded_at);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- Blocks UPDATE, DELETE, and TRUNCATE on the audit tables, and TRUNCATE (which skips row
-- triggers) on audited tables, whatever privileges the caller holds.
CREATE FUNCTION public.tactus_audit_immutable() RETURNS trigger
  LANGUAGE plpgsql SET search_path = ''
  AS $$
BEGIN
  IF TG_TABLE_NAME IN ('audit_log', 'global_audit_log') THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_audit: audit rows are append-only';
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'raise_exception',
    MESSAGE = 'tactus_audit: TRUNCATE would bypass the audit trail; delete the rows instead';
END
$$;
--> statement-breakpoint
-- Trigger firing doesn't check EXECUTE, so nobody needs it.
REVOKE ALL ON FUNCTION public.tactus_uuidv7(pg_catalog.timestamptz) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tactus_audit() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tactus_audit_immutable() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER audit_immutable_truncate BEFORE TRUNCATE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON public.global_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
CREATE TRIGGER audit_immutable_truncate BEFORE TRUNCATE ON public.global_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.tactus_audit_immutable();
--> statement-breakpoint
-- The app reads its own org's history through RLS and writes none of it.
REVOKE INSERT, UPDATE, DELETE ON public.audit_log FROM tactus_app;
--> statement-breakpoint
REVOKE ALL ON public.global_audit_log FROM tactus_app;
--> statement-breakpoint
-- The owner keeps INSERT (for the trigger) and SELECT. The guards block the rest even if re-granted.
REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_log, public.global_audit_log FROM tactus_migrator;
--> statement-breakpoint
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;
