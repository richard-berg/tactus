import { asTenant, SYNTHETIC_NOW } from '@tactus/test-db/fixtures';
import type { Client } from 'pg';
import { vi } from 'vitest';
import { sessionCookieFor } from './auth.ts';
import type { setupWithDb } from './app.ts';

/** Keep Better Auth's session time aligned with setupWithDb's FixedClock. */
export async function signedIn(
  { app, deps, logs }: ReturnType<typeof setupWithDb>,
  personId: string,
  migrator: Client,
) {
  vi.useFakeTimers({ toFake: ['Date'], now: SYNTHETIC_NOW.epochMilliseconds });
  return {
    cookie: await sessionCookieFor(app, personId),
    origin: deps.appOrigin,
    logs,
    auditCount(orgId: string) {
      // asTenant sets tactus.now as well as the tenant. withNow would start a second transaction.
      return asTenant(migrator, orgId, async () => {
        const { rows } = await migrator.query<{ n: number }>(
          'select count(*)::int as n from audit_log where org_id = $1',
          [orgId],
        );
        if (!rows[0]) throw new Error('Missing audit count');
        return rows[0].n;
      });
    },
  };
}
