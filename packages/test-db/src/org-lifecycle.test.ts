// Target: packages/test-db/src/org-lifecycle.test.ts
// Org lifecycle (#58): the database guard on org.status and went_live_at, for every role, and
// seedOrgs({ live }). The command and the status guard are tested in @tactus/commands.
import { schema } from '@tactus/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect } from 'vitest';
import {
  asTenant,
  ORG_A,
  ORG_B,
  seedOrgs,
  SYNTHETIC_NOW,
  withNow,
} from './fixtures/index.ts';
import { dbTest, type FreshDb } from './index.ts';

const RAISE_EXCEPTION = 'P0001';
const CHECK_VIOLATION = '23514';
const STARTS_IN_EVALUATION = 'tactus_org: a new org starts in evaluation';
const ONE_WAY = 'tactus_org: status only moves from evaluation to live';
const WENT_LIVE_ONCE = 'tactus_org: went_live_at never changes';
const NEW_ORG = '01920000-0000-7000-8000-00000000580a';
/** A stand-in for org values that must never reach an error (this package can't use canary()). */
const CANARY = 'tactus-canary-org-name-58c1';
const CANARY_SLUG = 'tactus-canary-slug-58c1';

interface PgError {
  code?: string;
  message?: string;
  detail?: string;
  hint?: string;
  where?: string;
}

/** The error a query fails with, or undefined if it succeeds. */
function failure(run: () => Promise<unknown>): Promise<PgError | undefined> {
  return run().then(
    () => undefined,
    (e: unknown) => e as PgError,
  );
}

type Role = 'app' | 'migrator';
const ROLES: readonly Role[] = ['app', 'migrator'];

/**
 * Seeds the orgs and returns a runner per role. App writes need a tenant, an actor, and tactus.now
 * (asTenant); migrator writes need tactus.now (withNow). Each call is its own transaction.
 */
async function setup(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedOrgs(migrator);
  const app = await freshDb.app();
  const as = (role: Role, text: string, params: unknown[] = []) =>
    role === 'app'
      ? asTenant(app, ORG_A, () => app.query(text, params))
      : withNow(migrator, () => migrator.query(text, params));
  return { migrator, as };
}

/** Makes ORG_B live the allowed way, as the migrator. */
async function makeLive(migrator: Client, orgId = ORG_B) {
  await withNow(migrator, () =>
    migrator.query(
      `update org set status = 'live', went_live_at = current_setting('tactus.now')::timestamptz where id = $1`,
      [orgId],
    ),
  );
}

const insertOrg = (status: string, name = 'New Org', slug = 'org-new') =>
  [
    `insert into org (id, slug, name, home_region, time_zone, locale, status, went_live_at)
   values ($1, $2, $3, 'us', 'UTC', 'en-US', $4, case when $4 = 'live' then current_setting('tactus.now')::timestamptz end)`,
    [NEW_ORG, slug, name, status],
  ] as const;

describe('the org status guard (NEW-58-1)', () => {
  for (const role of ROLES) {
    dbTest(
      `as ${role}: inserting a live org fails with P0001`,
      async ({ freshDb }) => {
        const { as } = await setup(freshDb);
        const [text, params] = insertOrg('live');
        expect(await failure(() => as(role, text, [...params]))).toMatchObject({
          code: RAISE_EXCEPTION,
          message: STARTS_IN_EVALUATION,
        });
      },
    );

    dbTest(
      `as ${role}: a live org can't go back to evaluation, and its went_live_at never changes`,
      async ({ freshDb }) => {
        const { migrator, as } = await setup(freshDb);
        await makeLive(migrator);
        expect(
          await failure(() =>
            as(
              role,
              `update org set status = 'evaluation', went_live_at = null where id = $1`,
              [ORG_B],
            ),
          ),
        ).toMatchObject({ code: RAISE_EXCEPTION, message: ONE_WAY });
        expect(
          await failure(() =>
            as(
              role,
              `update org set went_live_at = went_live_at + interval '1 second' where id = $1`,
              [ORG_B],
            ),
          ),
        ).toMatchObject({ code: RAISE_EXCEPTION, message: WENT_LIVE_ONCE });
      },
    );

    dbTest(
      `as ${role}: status and went_live_at must agree (23514)`,
      async ({ freshDb }) => {
        const { as } = await setup(freshDb);
        expect(
          await failure(() =>
            as(role, `update org set status = 'live' where id = $1`, [ORG_A]),
          ),
        ).toMatchObject({ code: CHECK_VIOLATION });
        expect(
          await failure(() =>
            as(
              role,
              `update org set went_live_at = current_setting('tactus.now')::timestamptz where id = $1`,
              [ORG_A],
            ),
          ),
        ).toMatchObject({ code: CHECK_VIOLATION });
      },
    );

    dbTest(
      `as ${role}: an evaluation org's other columns, and the move to live, pass the guard`,
      async ({ freshDb }) => {
        const { as } = await setup(freshDb);
        expect(
          await failure(() =>
            as(role, `update org set name = 'Renamed Org' where id = $1`, [
              ORG_A,
            ]),
          ),
        ).toBeUndefined();
        expect(
          await failure(() =>
            as(
              role,
              `update org set status = 'live', went_live_at = current_setting('tactus.now')::timestamptz where id = $1`,
              [ORG_A],
            ),
          ),
        ).toBeUndefined();
      },
    );
  }

  dbTest('guard errors contain no values from the row', async ({ freshDb }) => {
    const { migrator, as } = await setup(freshDb);
    const [text, params] = insertOrg('live', CANARY, CANARY_SLUG);
    const inserted = await failure(() => as('app', text, [...params]));
    await withNow(migrator, () =>
      migrator.query(`update org set name = $1 where id = $2`, [CANARY, ORG_B]),
    );
    await makeLive(migrator);
    const reverted = await failure(() =>
      as('app', `update org set status = 'evaluation' where id = $1`, [ORG_B]),
    );
    for (const error of [inserted, reverted]) {
      expect(error?.code).toBe(RAISE_EXCEPTION);
      const text = JSON.stringify({
        message: error?.message,
        detail: error?.detail,
        hint: error?.hint,
        where: error?.where,
      });
      expect(text).not.toContain(CANARY);
      expect(text).not.toContain(CANARY_SLUG);
      expect(text).not.toContain(ORG_B);
    }
  });
});

describe('seedOrgs({ live })', () => {
  dbTest(
    'makes the listed orgs live at SYNTHETIC_NOW and leaves the rest in evaluation; repeating it is a no-op',
    async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      await seedOrgs(migrator, { live: [ORG_B] });
      await seedOrgs(migrator, { live: [ORG_B] });
      const rows = await drizzle({ client: migrator })
        .select({
          id: schema.org.id,
          status: schema.org.status,
          wentLiveAt: schema.org.wentLiveAt,
        })
        .from(schema.org);
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(byId.get(ORG_A)?.status).toBe('evaluation');
      expect(byId.get(ORG_A)?.wentLiveAt).toBeNull();
      expect(byId.get(ORG_B)?.status).toBe('live');
      expect(byId.get(ORG_B)?.wentLiveAt?.toString()).toBe(
        SYNTHETIC_NOW.toString(),
      );
    },
  );

  dbTest(
    'with no options, every org stays in evaluation',
    async ({ freshDb }) => {
      const migrator = await freshDb.migrator();
      await seedOrgs(migrator);
      const rows = await drizzle({ client: migrator })
        .select({ status: schema.org.status })
        .from(schema.org);
      expect(new Set(rows.map((row) => row.status))).toEqual(
        new Set(['evaluation']),
      );
    },
  );
});
