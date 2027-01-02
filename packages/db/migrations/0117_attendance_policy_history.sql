-- #377. Capture only the directory fields in AttendancePolicy. Snapshot the
-- entire definition once per configuration, after its steps have been written.
CREATE FUNCTION public.tactus_policy_snapshot() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
  AS $$
BEGIN
  SELECT pg_catalog.jsonb_build_object(
    'id', l.id, 'ensembleId', l.ensemble_id, 'name', l.name, 'scope', l.scope,
    'windowDays', l.window_days, 'atRiskThreshold', l.at_risk_threshold::text,
    'atRiskCountsProjected', l.at_risk_counts_projected,
    'steps', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'name', s.name, 'threshold', s.threshold::text, 'guidance', s.guidance
      ) ORDER BY s.position)
      FROM public.escalation_step s
      WHERE s.org_id = l.org_id AND s.ladder_id = l.id
    ), '[]'::jsonb)
  ) INTO NEW.definition
  FROM public.escalation_ladder l
  WHERE l.org_id = NEW.org_id AND l.id = NEW.ladder_id;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tactus_policy_snapshot() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER capture_definition BEFORE INSERT ON public.attendance_policy_version
  FOR EACH ROW WHEN (NEW.definition IS NULL)
  EXECUTE FUNCTION public.tactus_policy_snapshot();
--> statement-breakpoint
-- The old command emits the same event under the same per-ensemble lock.
-- It has no explicit effective instant or adoption selection. Event IDs are
-- already UUIDv7 values minted by tx.emit under the command's frozen clock.
CREATE FUNCTION public.tactus_version_policy() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
  AS $$
DECLARE
  ladder uuid := (NEW.payload->>'ladderId')::uuid;
  effective text := NEW.payload->>'effectiveAt';
BEGIN
  -- Scheduled and superseded definitions are already saved by the new
  -- command. The legacy projection stays unchanged in those transactions.
  IF NEW.payload ? 'versionId' AND EXISTS (
    SELECT 1 FROM public.attendance_policy_version v
    WHERE v.org_id = NEW.org_id AND v.ladder_id = ladder
      AND v.id = (NEW.payload->>'versionId')::uuid
  ) THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.attendance_policy_version
    (org_id, id, ladder_id, revision, recorded_at, effective_at, baseline)
  SELECT NEW.org_id, COALESCE((NEW.payload->>'versionId')::uuid, NEW.id),
    ladder, COALESCE(max(v.revision), 0) + 1, NEW.occurred_at,
    CASE WHEN effective IS NULL THEN NEW.occurred_at
         WHEN effective LIKE '0000-%' THEN ('0001' || pg_catalog.substr(effective, 5) || ' BC')::timestamptz
         ELSE effective::timestamptz END,
    false
  FROM public.attendance_policy_version v
  WHERE v.org_id = NEW.org_id AND v.ladder_id = ladder;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.tactus_version_policy() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER version_policy AFTER INSERT ON public.domain_event
  FOR EACH ROW WHEN (NEW.type = 'attendance_policy.configured')
  EXECUTE FUNCTION public.tactus_version_policy();
--> statement-breakpoint
-- A pre-upgrade ladder is known only at migration. Reuse its tenant key for
-- the baseline. Do not invent past steps or read sensitive audit snapshots.
DO $$
DECLARE tenant record;
BEGIN
  FOR tenant IN SELECT id FROM public.org ORDER BY id LOOP
    PERFORM pg_catalog.set_config('tactus.org_id', tenant.id::text, true);
    INSERT INTO public.attendance_policy_version
      (org_id, id, ladder_id, revision, recorded_at, effective_at, baseline)
    SELECT l.org_id, l.id, l.id, 1, public.tactus_now(), public.tactus_now(), true
      FROM public.escalation_ladder l WHERE l.org_id = tenant.id;
  END LOOP;
  PERFORM pg_catalog.set_config('tactus.org_id', '', true);
END
$$;
