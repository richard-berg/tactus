-- Org lifecycle (#58): every org starts in evaluation, moves to live at most once, and never back,
-- for every role including the migrator. SECURITY INVOKER; messages never include values.
CREATE FUNCTION public.tactus_org_status_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'evaluation' THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_org: a new org starts in evaluation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'live' AND NEW.status <> 'live' THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_org: status only moves from evaluation to live';
  END IF;
  IF OLD.went_live_at IS NOT NULL AND NEW.went_live_at IS DISTINCT FROM OLD.went_live_at THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_org: went_live_at never changes';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Trigger firing doesn't check EXECUTE, so nobody needs it.
REVOKE ALL ON FUNCTION public.tactus_org_status_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER org_status_guard BEFORE INSERT OR UPDATE ON public.org
  FOR EACH ROW EXECUTE FUNCTION public.tactus_org_status_guard();
