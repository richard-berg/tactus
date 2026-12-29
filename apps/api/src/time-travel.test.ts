import { FixedClock, Temporal, timeContext } from '@tactus/clock';
import {
  grantRoleCommand,
  revokeRoleCommand,
  runCommand,
  type CommandContext,
} from '@tactus/commands';
import { encodeInstant, uuidv7 } from '@tactus/db';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  createSyntheticTables,
  ORG_A,
  ORG_B,
  seedSyntheticRows,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { escapeIdentifier, type Client } from 'pg';
import { afterEach, expect, test, vi } from 'vitest';
import type { RequestContext } from './context.ts';
import { mountFixtures, setupWithDb } from './fixtures/app.ts';
import { sessionCookieFor } from './fixtures/auth.ts';
import {
  ADMIN,
  MEMBER,
  MEMBER_ORG_PERSON,
  orgRequest,
  seedOrgLogins,
} from './fixtures/org.ts';
import { openApiDocument } from './openapi.ts';
import {
  ProblemSchema,
  problemTypes,
  problemTypeUri,
  type ProblemSlug,
} from './problems.ts';
import { parseAsOf } from './time-travel.ts';

const past = Temporal.Instant.from('2026-03-03T23:30:00.000001Z');
const header = 'Tactus-As-Of';
const headers = { [header]: past.toString() };
const observe = 'fixtures/context';
const wall = new FixedClock(SYNTHETIC_NOW);

afterEach(() => {
  vi.useRealTimers();
});

async function setup(freshDb: FreshDb) {
  const db = await seedOrgLogins(freshDb);
  vi.useFakeTimers({ toFake: ['Date'], now: SYNTHETIC_NOW.epochMilliseconds });
  const fixture = setupWithDb(freshDb);
  const spy = vi.fn<(ctx: RequestContext) => void>();
  mountFixtures(fixture.app, { onContext: spy });
  const admin = await orgRequest(fixture.app, {
    personId: ADMIN,
    orgId: ORG_A,
  });
  const member = await orgRequest(fixture.app, {
    personId: MEMBER,
    orgId: ORG_A,
  });
  return { ...fixture, db, admin, member, spy };
}

async function rejected(res: Response, slug: ProblemSlug) {
  expect(res.status).toBe(problemTypes[slug].status);
  expect(res.headers.get('vary')).toContain(header);
  const body = ProblemSchema.parse(await res.json());
  expect(body.type).toBe(problemTypeUri(slug));
  return body;
}

test.each([
  ['2026-03-03T19:00:00-05:00', '2026-03-04T00:00:00Z'],
  ['2026-03-03T23:30:00.000001999Z', past.toString()],
  [SYNTHETIC_NOW.toString(), SYNTHETIC_NOW.toString()],
  ['1970-01-01T00:00:00Z', '1970-01-01T00:00:00Z'],
])('parseAsOf converts %s to UTC microseconds', (value, expected) => {
  const parsed = parseAsOf(value, wall);
  expect(parsed.ok && parsed.instant.toString()).toBe(expected);
});

dbTest(
  'time travel pins only this request, retaining wall-clock logs and request IDs',
  async ({ freshDb }) => {
    const { admin, spy, clock, logs } = await setup(freshDb);
    const res = await admin(observe, {
      headers: { [header]: '2026-03-03T18:30:00.000001999-05:00' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get(header)).toBe(encodeInstant(past));
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('vary')).toContain(header);
    const ctx = spy.mock.calls[0]?.[0];
    expect(ctx?.clock.now().equals(past)).toBe(true);
    expect(ctx?.timeTravel?.instant.equals(past)).toBe(true);
    expect(ctx?.wallClock).toBe(clock);
    const requestId = res.headers.get('x-request-id') ?? '';
    expect(parseInt(requestId.replaceAll('-', '').slice(0, 12), 16)).toBe(
      SYNTHETIC_NOW.epochMilliseconds,
    );
    ctx?.log.info('fixture');
    expect(logs.records()).toMatchObject([
      { requestId, time: SYNTHETIC_NOW.toString(), asOf: encodeInstant(past) },
    ]);
    const live = await admin(observe);
    expect(live.headers.get('vary')).toContain(header);
    expect(live.headers.has(header)).toBe(false);
    expect(spy.mock.calls[1]?.[0].timeTravel).toBeNull();
    expect(spy.mock.calls[1]?.[0].clock).toBe(clock);
    expect(spy.mock.calls[1]?.[0].wallClock).toBe(clock);
    expect((await admin('me', { headers, method: 'HEAD' })).status).toBe(200);
  },
);

dbTest(
  'invalid headers have fixed errors before handler or write checks',
  async ({ freshDb }) => {
    const { app, admin, spy } = await setup(freshDb);
    for (const [value, code] of [
      ...[
        '2026-03-03T23:30:00',
        '2026-03-03',
        '2026-02-30T00:00:00Z',
        '2026-03-03T23:30Z',
        'junk',
        '',
        past.toString() + ',' + past.toString(),
        'x'.repeat(65),
      ].map((value) => [value, 'invalid_format'] as const),
      [SYNTHETIC_NOW.add({ microseconds: 1 }).toString(), 'too_big'],
      ['1969-12-31T23:59:59.999999999Z', 'too_small'],
    ] as const) {
      const response = await admin(observe, { headers: { [header]: value } });
      const body = await rejected(response, 'validation-failed');
      expect(body.errors).toMatchObject([
        { pointer: '/headers/tactus-as-of', code },
      ]);
      expect(response.headers.has(header)).toBe(false);
      if (value) expect(JSON.stringify(body)).not.toContain(value);
    }
    for (const path of ['/api/v1/health', '/api/v1/me/orgs']) {
      const body = await rejected(
        await app.request(path, { headers }),
        'validation-failed',
      );
      expect(body.errors).toMatchObject([
        { pointer: '/headers/tactus-as-of', code: 'invalid_value' },
      ]);
    }
    expect(spy).not.toHaveBeenCalled();
  },
);

dbTest(
  'only current admins can time travel, after session and tenant resolution',
  async ({ freshDb }) => {
    const { app, admin, member, pool, spy, clock } = await setup(freshDb);
    const operator = (): CommandContext => ({
      ...timeContext(clock, null),
      requestId: uuidv7(clock),
      orgId: ORG_A,
      actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
      source: 'admin',
    });
    const denied = async () => {
      const body = await rejected(
        await member(observe, { headers }),
        'forbidden',
      );
      expect(body.detail).toBe('You do not have permission to do this.');
    };
    await denied();
    const role = { orgPersonId: MEMBER_ORG_PERSON, role: 'org_admin' };
    const { roleAssignmentId } = await runCommand(
      pool,
      operator(),
      grantRoleCommand,
      { ...role, at: '2026-01-01T00:00:00Z' },
    );
    await runCommand(pool, operator(), revokeRoleCommand, {
      roleAssignmentId,
      at: '2026-04-01T00:00:00Z',
    });
    await denied();
    expect(spy).not.toHaveBeenCalled();
    await runCommand(pool, operator(), grantRoleCommand, {
      ...role,
      at: '2026-05-01T00:00:00Z',
    });
    expect((await member(observe, { headers })).status).toBe(204);
    expect((await admin('me', { headers })).status).toBe(200);
    const foreign = await orgRequest(app, { personId: MEMBER, orgId: ORG_B });
    for (const method of ['GET', 'POST']) {
      const path =
        method === 'GET' ? observe : 'fixtures/write/' + uuidv7(clock);
      await rejected(
        await app.request(`/api/v1/orgs/${ORG_A}/${path}`, { headers, method }),
        'unauthenticated',
      );
      const live = await rejected(await foreign(path, { method }), 'not-found');
      for (const value of [past.toString(), 'bad']) {
        const body = await rejected(
          await foreign(path, { method, headers: { [header]: value } }),
          'not-found',
        );
        expect(body).toEqual({ ...live, instance: body.instance });
      }
    }
    expect(spy).toHaveBeenCalledTimes(1);
  },
);

// FORCE RLS also applies to the migrator. Count each fixture tenant independently.
async function counts(db: Client) {
  const tables = await db.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname='public' order by tablename",
  );
  const columns = tables.rows.map(
    ({ tablename }) =>
      `(select count(*) from public.${escapeIdentifier(tablename)}) as ${escapeIdentifier(tablename)}`,
  );
  columns.push('(select count(*) from graphile_worker.jobs) as queued_jobs');
  const rows = [];
  for (const orgId of [ORG_A, ORG_B]) {
    rows.push(
      await asTenant(
        db,
        orgId,
        async () =>
          (
            await db.query<Record<string, string>>(
              `select ${columns.join(',')}`,
            )
          ).rows[0],
      ),
    );
  }
  return rows;
}

dbTest(
  'invariant 16: the OpenAPI write guard precedes validation, auth side effects and rate limits',
  async ({ freshDb }) => {
    const { app, clock, db, spy, mail } = await setup(freshDb);
    const cookie = await sessionCookieFor(app, ADMIN);
    const before = await counts(db);
    const signed = { ...headers, cookie, 'Sec-Fetch-Site': 'same-origin' };
    // A live lookup would rotate this session and write an audit record.
    vi.setSystemTime(SYNTHETIC_NOW.add({ hours: 25 }).epochMilliseconds);
    const guarded = [];
    for (const [path, item] of Object.entries(
      openApiDocument(app).paths ?? {},
    )) {
      for (const method of [
        'get',
        'head',
        'post',
        'put',
        'delete',
        'options',
        'trace',
        'patch',
      ] as const) {
        const operation = item[method];
        if (!operation) continue;
        const scoped = operation['x-tactus-org-scoped'] === true;
        if (
          scoped &&
          (method === 'get' ||
            method === 'head' ||
            operation['x-tactus-time-travel-read'] === true)
        )
          continue;
        const url = path
          .replace('{orgId}', ORG_A)
          .replaceAll(/\{[^}]+\}/g, () => uuidv7(clock));
        const res = await app.request(url, {
          method: method.toUpperCase(),
          headers: signed,
        });
        const body = await rejected(
          res,
          scoped ? 'time-travel-read-only' : 'validation-failed',
        );
        if (!scoped)
          expect(body.errors).toMatchObject([
            { code: 'invalid_value', pointer: '/headers/tactus-as-of' },
          ]);
        else expect(res.headers.get(header)).toBe(encodeInstant(past));
        guarded.push(operation.operationId);
      }
    }
    expect(guarded).toContain('writeFixture');
    expect(guarded).toContain('requestEmailCode');
    expect(guarded).not.toContain('postInsertFixture');
    await rejected(
      await app.request('/api/v1/auth/email-code', {
        method: 'POST',
        headers: { ...signed, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'synthetic@example.test' }),
      }),
      'validation-failed',
    );
    vi.setSystemTime(SYNTHETIC_NOW.add({ hours: 31 * 24 }).epochMilliseconds);
    await rejected(
      await app.request(`/api/v1/orgs/${ORG_A}/me`, { headers: signed }),
      'unauthenticated',
    );
    expect(spy).not.toHaveBeenCalled();
    expect(mail.sent).toHaveLength(0);
    expect(await counts(db)).toEqual(before);
  },
);

dbTest(
  'invariant 16: commands and database writes fail on GET and opted-in POST reads',
  async ({ freshDb }) => {
    const { admin, app, db, logs, spy } = await setup(freshDb);
    await createSyntheticTables(db);
    await seedSyntheticRows(db);
    app.get('/api/v1/fixtures/readonly-error', () => {
      throw Object.assign(new Error('read only'), { code: '25006' });
    });
    const before = await counts(db);
    await rejected(
      await admin('fixtures/command', { headers }),
      'time-travel-read-only',
    );
    expect(logs.records()).toEqual([]);
    for (const method of ['GET', 'POST']) {
      const res = await admin('fixtures/insert', { method, headers });
      await rejected(res, 'time-travel-read-only');
      expect(logs.records().at(-1)).toMatchObject({
        level: 'warn',
        method,
        route: '/api/v1/orgs/:orgId/fixtures/insert',
        requestId: res.headers.get('x-request-id'),
        asOf: encodeInstant(past),
      });
    }
    expect(logs.records()).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(await counts(db)).toEqual(before);
    const live = await admin('fixtures/insert');
    expect(live.status).toBe(204);
    await asTenant(db, ORG_A, async () => {
      const result = await db.query(
        'select id from synthetic_parent where org_id=$1 and id=$2',
        [ORG_A, live.headers.get('x-request-id')],
      );
      expect(result.rowCount).toBe(1);
    });
    await rejected(
      await app.request('/api/v1/fixtures/readonly-error'),
      'internal-error',
    );
    expect(logs.records().at(-1)).toMatchObject({ level: 'error' });
  },
);
