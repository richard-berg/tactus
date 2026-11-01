-- The person-org link mirror and the operator table (#30, C8, C9). See "People and orgs" in
-- packages/db/README.md.
--
-- person_org_link mirrors every linked org_person, so a person's orgs can be found without reading
-- other tenants' rows (strict FORCE RLS hides them). Only this trigger writes it: it's SECURITY
-- DEFINER, owned by the migrator, with search_path pinned and every name schema-qualified. Its
-- writes are audited in global_audit_log with the writer's actor, like any other. Messages never
-- include values.
CREATE FUNCTION public.tactus_person_org_link_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
  AS $$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.person_id IS NOT NULL
     AND (TG_OP = 'DELETE' OR NEW.person_id IS DISTINCT FROM OLD.person_id) THEN
    DELETE FROM public.person_org_link
      WHERE person_id = OLD.person_id AND linked_org_id = OLD.org_id;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.person_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.person_id IS DISTINCT FROM OLD.person_id) THEN
    INSERT INTO public.person_org_link (id, person_id, linked_org_id, org_person_id)
      VALUES (public.tactus_uuidv7(public.tactus_now()), NEW.person_id, NEW.org_id, NEW.id);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tactus_person_org_link_sync() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER person_org_link_sync AFTER INSERT OR UPDATE OF person_id OR DELETE
  ON public.org_person
  FOR EACH ROW EXECUTE FUNCTION public.tactus_person_org_link_sync();
--> statement-breakpoint
-- #21's default privileges granted tactus_app SELECT, INSERT, UPDATE, DELETE. The app only reads
-- these two: the trigger writes the mirror, and only the migrator grants operator status
-- (`db:grant-operator`).
REVOKE INSERT, UPDATE, DELETE ON public.person_org_link FROM tactus_app;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON public.platform_operator FROM tactus_app;
