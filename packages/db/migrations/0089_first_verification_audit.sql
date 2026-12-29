-- ADR-022, #142. Before the first-verification snapshot is appended, replace
-- each non-null email with a field-specific pseudonym local to this audit ID.
-- The only change is the verification flag, so both images use the same aliases.
CREATE FUNCTION public.tactus_first_verification_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
  AS $$
DECLARE
  aliases pg_catalog.jsonb;
BEGIN
  IF NEW.table_name = 'person' AND NEW.op = 'update'
     AND NEW.db_role = 'tactus_app' AND NEW.actor_kind = 'anonymous'
     AND NEW.changed_columns = ARRAY['email_verified']
     AND NEW.old_row -> 'email_verified' = 'false'::pg_catalog.jsonb
     AND NEW.new_row -> 'email_verified' = 'true'::pg_catalog.jsonb THEN
    aliases := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'login_email', CASE WHEN NEW.new_row ->> 'login_email' IS NOT NULL
                          THEN 'login:' || NEW.id::pg_catalog.text END,
      'email', CASE WHEN NEW.new_row ->> 'email' IS NOT NULL
                    THEN 'contact:' || NEW.id::pg_catalog.text END
    ));
    NEW.old_row := NEW.old_row || aliases;
    NEW.new_row := NEW.new_row || aliases;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.tactus_first_verification_audit() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER first_verification_audit BEFORE INSERT ON public.global_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.tactus_first_verification_audit();
