-- Mirrors DEFAULT_POLICY_BINDINGS (#154); tests pin these immutable migration defaults to the contract.
DO $$
DECLARE tenant record;
BEGIN
  FOR tenant IN SELECT id FROM public.org ORDER BY id LOOP
    PERFORM pg_catalog.set_config('tactus.org_id', tenant.id::text, true);
    INSERT INTO public.policy_binding (org_id, id, policy, audience)
    SELECT tenant.id, public.tactus_uuidv7(public.tactus_now()), defaults.policy, defaults.audience
    FROM (VALUES
      ('login_access', '{"version":1,"root":{"kind":"or","of":[{"kind":"hasRole","role":"org_admin"},{"kind":"hasRole","role":"member"}]}}'::jsonb),
      ('directory_listing', '{"version":1,"root":{"kind":"or","of":[{"kind":"hasRole","role":"org_admin"},{"kind":"hasRole","role":"member"}]}}'::jsonb),
      ('attendance_tracked', '{"version":1,"root":{"kind":"hasRole","role":"member"}}'::jsonb)
    ) AS defaults(policy, audience)
    ON CONFLICT (org_id, policy) DO NOTHING;
  END LOOP;
  PERFORM pg_catalog.set_config('tactus.org_id', '', true);
END;
$$;