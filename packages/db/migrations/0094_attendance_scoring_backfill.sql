-- Recover scoring cutoffs from directory-only domain events. Leave unknown cutoffs NULL.
DO $$
DECLARE tenant record;
BEGIN
  FOR tenant IN SELECT id FROM public.org ORDER BY id LOOP
    PERFORM pg_catalog.set_config('tactus.org_id', tenant.id::text, true);

    -- A command's clock is sampled before the production lock. Pick the last transition
    -- in transaction and emit order, even if its clock went backwards.
    WITH last_transition AS (
      SELECT DISTINCT ON ((payload->>'productionId')::uuid)
        (payload->>'productionId')::uuid AS production_id, payload->>'to' AS state, occurred_at
      FROM public.domain_event
      WHERE org_id = tenant.id AND type = 'production.state_changed'
      ORDER BY 1, xact_id DESC, seq DESC
    )
    UPDATE public.production p SET cancelled_at = t.occurred_at
    FROM last_transition t
    WHERE p.org_id = tenant.id AND p.id = t.production_id
      AND t.state = 'cancelled' AND p.state = 'cancelled' AND p.cancelled_at IS NULL;

    -- Applied RSVP timestamps never decrease. Ignore note-only saves and superseded writes.
    -- Only write rows whose scoring information differs from the last write.
    WITH answers AS (
      SELECT DISTINCT ON ((payload->>'orgPersonId')::uuid, (payload->>'eventId')::uuid)
        (payload->>'orgPersonId')::uuid AS person_id, (payload->>'eventId')::uuid AS event_id,
        payload->>'to' AS value,
        -- RSVP events store UTC ISO instants. PostgreSQL spells ISO year 0000 as 0001 BC.
        (CASE WHEN payload->>'recordedAt' LIKE '0000-%'
          THEN '0001' || substr(payload->>'recordedAt', 5) || ' BC'
          ELSE payload->>'recordedAt' END)::timestamptz AS changed_at,
        payload->>'source' = 'import' AS imported
      FROM public.domain_event
      WHERE org_id = tenant.id AND type = 'rsvp.changed'
        AND payload->>'from' IS DISTINCT FROM payload->>'to'
      ORDER BY 1, 2, changed_at DESC, xact_id DESC, seq DESC
    )
    UPDATE public.rsvp r SET answer_changed_at = a.changed_at, answer_imported = a.imported
    FROM answers a
    WHERE r.org_id = tenant.id AND r.org_person_id = a.person_id AND r.event_id = a.event_id
      AND r.value = a.value AND r.answer_changed_at IS NULL AND a.changed_at <= r.recorded_at
      AND (a.changed_at < r.recorded_at OR a.imported <> (r.source = 'import'));
  END LOOP;
  PERFORM pg_catalog.set_config('tactus.org_id', '', true);
END;
$$;
