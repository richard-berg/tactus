import { timeContext } from '@tactus/clock';
import {
  grantRoleCommand,
  runCommand,
  setPolicyBindingCommand,
  type CommandContext,
} from '@tactus/commands';
import { uuidv7 } from '@tactus/db';
import { ROLE_CAPABILITIES } from '@tactus/domain';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_PEOPLE,
  ORG_B,
  ORG_B_PEOPLE,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  withNow,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, vi } from 'vitest';
import { createApp } from './app.ts';
import { setupWithDb, VALID_ID } from './fixtures/app.ts';
import { sessionCookieFor } from './fixtures/auth.ts';
import {
  ADMIN,
  ALUM,
  ALUM_ORG_PERSON,
  MEMBER,
  MEMBER_ORG_PERSON,
  orgRequest,
  seedOrgLogins,
} from './fixtures/org.ts';
import { orgRead, requireOrg } from './org.ts';
import { problemTypeUri } from './problems.ts';

const list = '/api/v1/me/orgs';
const me = (orgId: string) => `/api/v1/orgs/${orgId}/me`;
const orgA = {
  id: ORG_A,
  slug: 'org-a',
  name: 'Synthetic Org A',
  status: 'evaluation',
  locale: 'en-US',
  timeZone: 'America/New_York',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup(freshDb: FreshDb) {
  const db = await seedOrgLogins(freshDb);
  vi.useFakeTimers({ toFake: ['Date'], now: SYNTHETIC_NOW.epochMilliseconds });
  const f = setupWithDb(freshDb);
  const operator = (): CommandContext => ({
    orgId: ORG_A,
    actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
    source: 'admin',
    ...timeContext(f.clock, null),
    requestId: uuidv7(f.clock),
  });
  return { ...f, db, operator };
}

async function ok(res: Response) {
  expect(res.status).toBe(200);
  return res.json() as Promise<unknown>;
}

async function notFound(res: Response) {
  expect(res.status).toBe(404);
  expect(await res.text()).toBe(
    JSON.stringify({
      type: problemTypeUri('not-found'),
      title: 'Not found',
      status: 404,
      instance: `urn:uuid:${String(res.headers.get('x-request-id'))}`,
    }),
  );
}

dbTest(
  'membership uses the org profile and sorted org-wide grants for the signed-in person',
  async ({ freshDb }) => {
    const { app, logs } = await setup(freshDb);
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    expect(await ok(await admin('me'))).toEqual({
      org: orgA,
      orgPersonId: ORG_A_PEOPLE[0]?.id,
      displayName: 'Lin Linked',
      capabilities: [...ROLE_CAPABILITIES.org_admin].sort(),
    });
    expect(await ok(await member('me'))).toEqual({
      org: orgA,
      orgPersonId: MEMBER_ORG_PERSON,
      displayName: 'Al',
      capabilities: [...ROLE_CAPABILITIES.member].sort(),
    });
    expect(logs.records()).toEqual([]);
  },
);

dbTest(
  'access logs omit org names, display names and capabilities on success and refusal',
  async ({ freshDb }) => {
    const { app, deps, logs } = await setup(freshDb);
    const signed = { headers: { cookie: await sessionCookieFor(app, ADMIN) } };
    // Include the standard access log that setupWithDb filters out of diagnostic assertions.
    const observed = createApp({
      ...deps,
      logger: createLogger({
        clock: deps.clock,
        policy: redactionPolicy([]),
        destination: logs.destination,
      }),
    });
    await ok(await observed.request(me(ORG_A), signed));
    await notFound(await observed.request(me(VALID_ID), signed));
    expect(logs.records()).toMatchObject([
      { msg: 'request', status: 200 },
      { msg: 'request', status: 404 },
    ]);
    for (const value of [
      orgA.name,
      'Lin Linked',
      ...ROLE_CAPABILITIES.org_admin,
    ]) {
      expect(logs.text()).not.toContain(value);
    }
  },
);

dbTest(
  'listMyOrgs rechecks each link and orders by English name rather than org ID',
  async ({ freshDb }) => {
    const { app, db } = await setup(freshDb);
    await withNow(db, () =>
      db.query('update org set name = $1 where id = $2', ['á choir', ORG_B]),
    );
    async function items(personId: string) {
      const cookie = await sessionCookieFor(app, personId);
      return ok(await app.request(list, { headers: { cookie } }));
    }
    expect(await items(ADMIN)).toEqual({
      items: [
        {
          id: ORG_B,
          slug: 'org-b',
          name: 'á choir',
          status: 'evaluation',
          locale: 'en-GB',
          timeZone: 'Europe/London',
        },
        orgA,
      ],
    });
    expect(await items(MEMBER)).toEqual({ items: [orgA] });
    expect(await items(ALUM)).toEqual({ items: [] });
  },
);

dbTest(
  'both operations require a session before validating the UUID',
  async ({ freshDb }) => {
    const { app, logs } = await setup(freshDb);
    for (const path of [list, me(ORG_A), me('bad')]) {
      const response = await app.request(path);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        type: problemTypeUri('unauthenticated'),
      });
    }
    const cookie = await sessionCookieFor(app, MEMBER);
    const res = await app.request(me('bad'), { headers: { cookie } });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      type: problemTypeUri('validation-failed'),
      errors: [{ pointer: '/path/orgId' }],
    });
    expect(logs.records()).toEqual([]);
  },
);

dbTest(
  'invariant 2: foreign, missing, unlinked, excluded and unresolvable org access all return exactly the same 404',
  async ({ freshDb }) => {
    const { app, db, logs } = await setup(freshDb);
    const headers = { cookie: await sessionCookieFor(app, MEMBER) };
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const alum = await orgRequest(app, { personId: ALUM, orgId: ORG_A });
    await notFound(await app.request(me(ORG_B), { headers }));
    await notFound(await app.request(me(VALID_ID), { headers }));
    await notFound(await alum('me'));
    await asTenant(db, ORG_A, () =>
      db.query(
        'update org_person set person_id = null where org_id = $1 and id = $2',
        [ORG_A, MEMBER_ORG_PERSON],
      ),
    );
    await notFound(await app.request(me(ORG_A), { headers }));
    await asTenant(db, ORG_A, () =>
      db.query(
        "update policy_binding set audience = $1 where org_id = $2 and policy = 'login_access'",
        [{ version: 1, root: { kind: 'inGroup', group: VALID_ID } }, ORG_A],
      ),
    );
    await notFound(await admin('me'));
    await asTenant(db, ORG_A, () =>
      db.query(
        "delete from policy_binding where org_id = $1 and policy = 'login_access'",
        [ORG_A],
      ),
    );
    await notFound(await admin('me'));
    expect(logs.records()).toEqual([]);
  },
);

dbTest(
  'live login policy changes affect both reads immediately, independently of capabilities',
  async ({ freshDb }) => {
    const { app, pool, operator } = await setup(freshDb);
    const headers = { cookie: await sessionCookieFor(app, MEMBER) };
    await ok(await app.request(me(ORG_A), { headers }));
    await runCommand(pool, operator(), setPolicyBindingCommand, {
      policy: 'login_access',
      audience: { version: 1, root: { kind: 'hasRole', role: 'org_admin' } },
    });
    await notFound(await app.request(me(ORG_A), { headers }));
    expect(await ok(await app.request(list, { headers }))).toEqual({
      items: [],
    });
    await runCommand(pool, operator(), setPolicyBindingCommand, {
      policy: 'login_access',
      audience: {
        version: 1,
        root: { kind: 'people', ids: [ALUM_ORG_PERSON] },
      },
    });
    const alum = await orgRequest(app, { personId: ALUM, orgId: ORG_A });
    expect(await ok(await alum('me'))).toMatchObject({
      orgPersonId: ALUM_ORG_PERSON,
      capabilities: [],
    });
  },
);

dbTest(
  'wall-clock roles and login access ignore future grants and observe new grants on the next request',
  async ({ freshDb }) => {
    const { app, pool, operator } = await setup(freshDb);
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const alum = await orgRequest(app, { personId: ALUM, orgId: ORG_A });
    const at = SYNTHETIC_NOW.add({ seconds: 1 }).toString();
    await runCommand(pool, operator(), grantRoleCommand, {
      orgPersonId: ALUM_ORG_PERSON,
      role: 'member',
      at,
    });
    await runCommand(pool, operator(), grantRoleCommand, {
      orgPersonId: MEMBER_ORG_PERSON,
      role: 'org_admin',
      at,
    });
    await notFound(await alum('me'));
    expect(await ok(await member('me'))).toMatchObject({
      capabilities: [...ROLE_CAPABILITIES.member].sort(),
    });
    await runCommand(pool, operator(), grantRoleCommand, {
      orgPersonId: MEMBER_ORG_PERSON,
      role: 'librarian',
    });
    expect(await ok(await member('me'))).toMatchObject({
      capabilities: [...ROLE_CAPABILITIES.librarian].sort(),
    });
  },
);

dbTest(
  'orgRead checks permissions before opening a tenant-scoped read, with RLS even without a filter',
  async ({ freshDb }) => {
    const { app, logs } = await setup(freshDb);
    app.get('/api/v1/orgs/:orgId/edit', async (c) =>
      c.json(await orgRead(c, 'rosters:write', () => Promise.resolve(true))),
    );
    app.get('/api/v1/orgs/:orgId/visible', async (c) =>
      c.json(
        await orgRead(
          c,
          null,
          async (db) =>
            (await db.execute('select distinct org_id from org_person')).rows,
        ),
      ),
    );
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    for (const request of [member, admin]) {
      expect(await ok(await request('visible'))).toEqual([{ org_id: ORG_A }]);
    }
    expect(await ok(await admin('edit'))).toBe(true);
    const denied = await member('edit');
    expect(denied.status).toBe(403);
    const problem = await denied.text();
    expect(problem).toContain(problemTypeUri('forbidden'));
    expect(problem).not.toContain('rosters');
    expect(logs.records()).toEqual([]);
  },
);

dbTest(
  'request permissions cache concurrent checks by capability and target and preserve foreign-target 404s',
  async ({ freshDb }) => {
    const { app, pool } = await setup(freshDb);
    const connect = vi.spyOn(pool, 'connect');
    const foreign = {
      kind: 'person',
      orgPersonId: ORG_B_PEOPLE[0]?.id ?? '',
    } as const;
    app.get('/api/v1/orgs/:orgId/check', async (c) => {
      const { permissions } = requireOrg(c);
      connect.mockClear();
      const first = await Promise.all([
        permissions.can('people:read'),
        permissions.can('people:read', { kind: 'org' }),
      ]);
      const again = await permissions.can('people:read');
      await permissions.assert('people:read');
      const calls = connect.mock.calls.length;
      const hidden = await permissions.can('people:read', foreign);
      return c.json({
        first,
        again,
        calls,
        hidden,
        self: permissions.isSelf(MEMBER_ORG_PERSON),
      });
    });
    app.get('/api/v1/orgs/:orgId/foreign', async (c) => {
      await requireOrg(c).permissions.assert('people:read', foreign);
      return c.text('unexpected');
    });
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    expect(await ok(await member('check'))).toEqual({
      first: [true, true],
      again: true,
      calls: 1,
      hidden: false,
      self: true,
    });
    await notFound(await member('foreign'));
  },
);
