import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { uuidv7 } from '@tactus/db';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { afterEach, expect, vi } from 'vitest';
import { setupWithDb } from './fixtures/app.ts';
import { ADMIN, MEMBER, orgRequest, seedOrgLogins } from './fixtures/org.ts';
import { problemTypeUri } from './problems.ts';

const list = 'mail-allowlist';
const outbox = 'captured-mail';
const post = (address = 'OP@test.example') => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ address, note: 'Operator' }),
});
const remove = { method: 'DELETE' };

afterEach(() => {
  vi.useRealTimers();
});
async function setup(freshDb: FreshDb) {
  const db = await seedOrgLogins(freshDb);
  vi.useFakeTimers({ toFake: ['Date'], now: SYNTHETIC_NOW.epochMilliseconds });
  const { app, clock, logs } = setupWithDb(freshDb);
  const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
  const capture = async (
    orgId: string,
    origin = 'report',
    originId: string | null = null,
    replay = false,
  ) => {
    const id = uuidv7(clock);
    const asOf = replay
      ? SYNTHETIC_NOW.subtract({ hours: 30 * 24 }).toString()
      : null;
    await asTenant(db, orgId, () =>
      db.query(
        `insert into captured_mail
      (org_id,id,origin,origin_id,reason,as_of,intended_recipients,from_header,reply_to,subject,text_body,html_body,headers,idempotency_key,captured_at)
      values ($1,$2,$3,$4,$5,$6,$7,'reports@test.example','{}','Report','Text','<p>Source</p>','{}',$8,public.tactus_now())`,
        [
          orgId,
          id,
          origin,
          originId,
          replay ? 'replay' : 'not_allowlisted',
          asOf,
          ['a@test.example', 'b@test.example'],
          id,
        ],
      ),
    );
    return id;
  };
  return { app, admin, capture, clock, logs };
}

dbTest(
  'allowlist API normalizes, returns existing entries, enforces 50, validates and isolates deletes',
  async ({ freshDb }) => {
    const { app, admin, logs } = await setup(freshDb);
    const other = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    const bad = canary('invalid-email');
    const invalid = await admin(list, post(bad));
    expect(invalid.status).toBe(422);
    expectNoCanaries([logs.text(), await invalid.text()], [bad]);
    const added = await admin(list, post());
    expect(added.status).toBe(201);
    const entry = (await added.json()) as { id: string };
    expect(entry).toEqual({
      id: entry.id,
      address: 'op@test.example',
      note: 'Operator',
      createdAt: SYNTHETIC_NOW.toString(),
    });
    const existing = await admin(list, post('op@test.example'));
    expect(existing.status).toBe(200);
    expect(await existing.json()).toEqual(entry);
    expect(await (await admin(list)).json()).toEqual({ items: [entry] });
    for (let i = 1; i < 50; i++)
      expect(
        (await admin(list, post('op' + String(i) + '@test.example'))).status,
      ).toBe(201);
    const full = await admin(list, post('other@test.example'));
    expect(full.status).toBe(409);
    expect(await full.json()).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'mail_allowlist_full',
    });
    const path = list + '/' + entry.id;
    expect((await other(path, remove)).status).toBe(404);
    expect((await admin(path, remove)).status).toBe(204);
    expect((await admin(path, remove)).status).toBe(404);
  },
);

dbTest(
  'outbox summaries paginate in descending ID order with independent filters and JSON details',
  async ({ freshDb }) => {
    const { admin, capture, clock } = await setup(freshDb);
    const originId = uuidv7(clock);
    const report = await capture(ORG_A, 'report', originId, true);
    const ids = [
      report,
      await capture(ORG_A, 'report'),
      await capture(ORG_A, 'notification'),
      await capture(ORG_A, 'list'),
      await capture(ORG_A, 'reminder'),
    ]
      .sort()
      .reverse();
    const otherOrigin = uuidv7(clock);
    const foreign = await capture(ORG_B, 'report', otherOrigin);
    const page = async (query: string) => {
      const response = await admin(outbox + '?' + query);
      expect(response.status).toBe(200);
      return response.json() as Promise<{
        items: { id: string }[];
        nextCursor: string | null;
      }>;
    };
    const first = await page('limit=2');
    const second = await page('limit=2&cursor=' + String(first.nextCursor));
    const third = await page('limit=2&cursor=' + String(second.nextCursor));
    expect(third.nextCursor).toBeNull();
    expect(
      [...first.items, ...second.items, ...third.items].map((r) => r.id),
    ).toEqual(ids);
    const summary = {
      id: report,
      origin: 'report',
      originId,
      reason: 'replay',
      asOf: SYNTHETIC_NOW.subtract({ hours: 30 * 24 }).toString(),
      capturedAt: SYNTHETIC_NOW.toString(),
      subject: 'Report',
    };
    expect((await page('origin=report')).items).toHaveLength(2);
    for (const filter of ['reason=replay', 'originId=' + originId])
      expect((await page(filter)).items).toEqual([
        { ...summary, recipientCount: 2 },
      ]);
    expect((await page('origin=list&reason=replay')).items).toEqual([]);
    expect(
      (await page('originId=' + originId + '&reason=not_allowlisted')).items,
    ).toEqual([]);
    expect(
      (await page('originId=' + originId + '&cursor=' + report)).items,
    ).toEqual([]);
    for (const id of [otherOrigin, uuidv7(clock)]) {
      const response = await admin(outbox + '?originId=' + id);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        type: problemTypeUri('not-found'),
      });
    }
    for (const filter of [
      'limit=0',
      'limit=101',
      'limit=2.5',
      'cursor=bad',
      'reason=unknown',
      'origin=other',
      'originId=bad',
    ])
      expect((await admin(outbox + '?' + filter)).status).toBe(422);
    expect((await page('limit=100')).items).toHaveLength(5);
    expect((await admin(outbox + '/' + foreign)).status).toBe(404);
    const details = await admin(outbox + '/' + report);
    expect(details.headers.get('Content-Type')).toContain('application/json');
    expect(await details.json()).toEqual({
      ...summary,
      orgId: ORG_A,
      intendedRecipients: ['a@test.example', 'b@test.example'],
      fromHeader: 'reports@test.example',
      replyTo: [],
      textBody: 'Text',
      htmlBody: '<p>Source</p>',
      headers: {},
      idempotencyKey: report,
    });
  },
);

dbTest(
  'all evaluation operations refuse members and conceal other orgs',
  async ({ freshDb }) => {
    const { app, capture, admin } = await setup(freshDb);
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const foreign = await orgRequest(app, { personId: MEMBER, orgId: ORG_B });
    const { id } = (await (await admin(list, post())).json()) as { id: string };
    const captured = await capture(ORG_A);
    for (const [path, init] of [
      [list, {}],
      [list, post()],
      [list + '/' + id, remove],
      [outbox, {}],
      [outbox + '/' + captured, {}],
    ] as const) {
      const response = await member(path, init);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        type: problemTypeUri('forbidden'),
      });
      expect((await foreign(path, init)).status).toBe(404);
    }
  },
);

dbTest(
  'time travel exposes the replay outbox and refuses both allowlist writes',
  async ({ freshDb }) => {
    const { admin, capture } = await setup(freshDb);
    const id = await capture(ORG_A, 'report', null, true);
    const allowed = (await (await admin(list, post())).json()) as {
      id: string;
    };
    const headers = {
      'Tactus-As-Of': SYNTHETIC_NOW.subtract({ hours: 30 * 24 }).toString(),
    };
    const summary = await admin(outbox, { headers });
    expect(await summary.json()).toMatchObject({
      items: [{ id, reason: 'replay' }],
    });
    const details = await admin(outbox + '/' + id, { headers });
    expect(await details.json()).toMatchObject({
      id,
      reason: 'replay',
      capturedAt: SYNTHETIC_NOW.toString(),
    });
    for (const res of [
      await admin(list, {
        ...post('new@test.example'),
        headers: { ...headers, ...post().headers },
      }),
      await admin(list + '/' + allowed.id, { ...remove, headers }),
    ]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        type: problemTypeUri('time-travel-read-only'),
      });
    }
    expect(await (await admin(list)).json()).toEqual({ items: [allowed] });
  },
);
