-- The attendance guard (#34): invariants 5, 6, and 19 for every writer, not only the commands.
-- See "Attendance" in packages/db/README.md. It locks the event row and its type row FOR SHARE, so a
-- concurrent cancellation or type change waits for this write, or this write waits for it and then
-- sees the new values. SECURITY INVOKER (it reads only the caller's tenant), an empty search_path,
-- schema-qualified names, no dynamic SQL, and literal messages that never include values. A missing
-- event is left to the foreign key.
CREATE FUNCTION public.tactus_attendance_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
  AS $$
DECLARE
  tracks boolean;
  event_status text;
BEGIN
  SELECT t.tracks_attendance, e.status INTO tracks, event_status
    FROM public.event e
    JOIN public.event_type t ON t.org_id = e.org_id AND t.id = e.event_type_id
    WHERE e.org_id = NEW.org_id AND e.id = NEW.event_id
    FOR SHARE OF e, t;
  IF FOUND THEN
    IF NOT tracks THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_attendance: event type does not track attendance';
    END IF;
    IF event_status = 'cancelled' THEN
      RAISE EXCEPTION USING ERRCODE = 'raise_exception',
        MESSAGE = 'tactus_attendance: event is cancelled';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.source <> 'leave' AND NEW.source = 'leave' THEN
    RAISE EXCEPTION USING ERRCODE = 'raise_exception',
      MESSAGE = 'tactus_attendance: a leave mark cannot replace a recorded mark';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Trigger firing doesn't check EXECUTE, so nobody needs it.
REVOKE ALL ON FUNCTION public.tactus_attendance_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER attendance_guard BEFORE INSERT OR UPDATE ON public.attendance
  FOR EACH ROW EXECUTE FUNCTION public.tactus_attendance_guard();