import { timeContext } from '@tactus/clock';
import { grantRoleCommand, runCommand } from '@tactus/commands';
import { schema, sensitiveColumns, uuidv7 } from '@tactus/db';
import {
  MessageTemplate,
  RenderedPreview,
  TEMPLATE_KINDS,
} from '@tactus/domain';
import { MailSendError } from '@tactus/mail';
import { createRecordingMailProvider, decodeMime } from '@tactus/mail/testing';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_EVENTS,
  ORG_A_PRODUCTIONS,
  ORG_B,
  ORG_B_EVENTS,
  ORG_B_PEOPLE,
  ORG_B_PRODUCTIONS,
  seedAttendance,
  seedOrgs,
  seedRosters,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, vi } from 'vitest';
import { setupWithDb } from './fixtures/app.ts';
import {
  ADMIN,
  MEMBER,
  MEMBER_ORG_PERSON,
  orgRequest,
  seedOrgLogins,
} from './fixtures/org.ts';
import { problemTypeUri } from './problems.ts';

const list = 'message-templates';
const catalogs = 'message-template-catalogs';
const preview = list + '/preview';
const send = list + '/test-send';
const author = 'author@example.org';
const member = 'singer@example.org';
const draft = {
  kind: 'event_relative',
  subject: '{{ event.title }}',
  body: 'Hello **{{ recipient.first_name }}**! RSVP={{ recipient.rsvp }}',
};
const input = { name: 'Winter', ...draft };
const render = {
  template: draft,
  orgPersonId: MEMBER_ORG_PERSON,
  subject: { type: 'event', id: ORG_A_EVENTS.winter.rehearsal1 },
};
const foreign = {
  template: draft,
  orgPersonId: ORG_B_PEOPLE[1]?.id,
  subject: { type: 'event', id: ORG_B_EVENTS.winter.rehearsal1 },
};
const travel = { 'Tactus-As-Of': '2026-10-21T12:00:00Z' };
function post(body: unknown, headers: Record<string, string> = {}) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup(
  freshDb: FreshDb,
  notifications?: { notifyMailDomain?: string },
  allowedFromDomains = ['mail.example.test'],
) {
  const db = await seedOrgLogins(freshDb);
  await seedOrgs(db, { live: [ORG_B] });
  await seedRosters(db);
  await seedAttendance(db);
  for (const orgId of [ORG_A, ORG_B]) {
    await asTenant(db, orgId, () =>
      db.query(
        'update org_person set email = case when person_id = $1 then $2 else $3 end where org_id = $4',
        [ADMIN, author, member, orgId],
      ),
    );
  }
  vi.useFakeTimers({ toFake: ['Date'], now: SYNTHETIC_NOW.epochMilliseconds });
  const fixture = setupWithDb(
    freshDb,
    createRecordingMailProvider({ allowedFromDomains }),
    undefined,
    notifications,
  );
  const admin = await orgRequest(fixture.app, {
    personId: ADMIN,
    orgId: ORG_A,
  });
  async function create() {
    const res = await admin(list, post(input));
    expect(res.status).toBe(201);
    return MessageTemplate.parse(await res.json());
  }
  const events = (orgId: string) =>
    asTenant(
      db,
      orgId,
      async () =>
        (
          await db.query<{ payload: unknown }>(
            "select payload from domain_event where org_id = $1 and type = 'message_template.test_sent' order by id",
            [orgId],
          )
        ).rows,
    );
  return { ...fixture, db, admin, create, events };
}

dbTest(
  'template CRUD returns the saved version, sorts by name and checks org-wide permissions',
  async ({ freshDb }) => {
    const { app, admin, create } = await setup(freshDb);
    const saved = await create();
    expect(saved).toEqual({
      ...input,
      id: saved.id,
      catalogVersion: 1,
      updatedAt: SYNTHETIC_NOW.toString(),
    });
    const path = list + '/' + saved.id;
    expect(await (await admin(path)).json()).toEqual(saved);
    const duplicate = await admin(list, post(input));
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'name_taken',
    });
    const first = MessageTemplate.parse(
      await (await admin(list, post({ ...input, name: 'Autumn' }))).json(),
    );
    expect(await (await admin(list)).json()).toEqual({ items: [first, saved] });
    const patch = { name: 'Summer', subject: 'Subject', body: 'Edited' };
    const put = { ...post(patch), method: 'PUT' };
    const updated = await admin(path, put);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({ ...saved, ...patch });
    expect((await admin(path, { ...post(input), method: 'PUT' })).status).toBe(
      422,
    );
    const remove = { method: 'DELETE' };
    const other = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    for (const init of [undefined, put, remove])
      expect((await other(path, init)).status).toBe(404);
    const denied = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    for (const [route, init] of [
      [list],
      [catalogs],
      [path],
      [list, post(input)],
      [path, put],
      [path, remove],
      [preview, post(render)],
      [send, post(render)],
    ] as const)
      expect((await denied(route, init)).status).toBe(403);
    expect((await admin(path, remove)).status).toBe(204);
    expect((await admin(path)).status).toBe(404);
  },
);

dbTest(
  'invariant 21: save, preview and test send return issue coordinates without source text',
  async ({ freshDb }) => {
    const { admin, mail, logs } = await setup(freshDb);
    const secret = canary('source');
    const body =
      secret +
      '\n{{ recipient.custom.medical }}\n{{ recipient["' +
      secret +
      '"] }}';
    const invalid = { ...render, template: { ...draft, body } };
    for (const route of [list, preview, send]) {
      const res = await admin(
        route,
        post(route === list ? { ...input, body } : invalid),
      );
      expect(res.status).toBe(422);
      const problem: unknown = await res.json();
      expect(problem).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code: 'invalid_template',
        details: {
          issues: [
            { part: 'body', code: 'unknown_field', line: 2, column: 4 },
            { part: 'body', code: 'unknown_field', line: 3, column: 4 },
          ],
        },
      });
      expectNoCanaries([problem, logs.text()], [secret]);
    }
    expect(mail.sent).toEqual([]);
  },
);

dbTest(
  'rejects invalid rendered content before evaluation capture or live delivery',
  async ({ freshDb }) => {
    const { app, admin, events, logs, mail, deps } = await setup(freshDb);
    const live = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    const gate = vi.spyOn(deps.orgMailer, 'send');
    const encoded = '=?utf-8?B?SGVsbG8=?=';
    const oversized =
      '{% capture x %}' +
      '歌'.repeat(10000) +
      '{% endcapture %}' +
      '{{ x }}'.repeat(18);
    for (const [subject, body, part, code] of [
      [encoded, 'Dear singer', 'subject', 'syntax'],
      ['Reminder', oversized, 'body', 'too_large'],
      ['Reminder', '', 'body', 'syntax'],
    ] as const) {
      for (const [request, orgPersonId] of [
        [admin, render.orgPersonId],
        [live, foreign.orgPersonId],
      ] as const) {
        const res = await request(
          send,
          post({ template: { kind: 'recurring', subject, body }, orgPersonId }),
        );
        expect(res.status).toBe(422);
        const result: unknown = await res.json();
        expect(result).toMatchObject({
          type: problemTypeUri('command-rejected'),
          code: 'invalid_template',
          details: { issues: [{ part, code, line: 1, column: 1 }] },
        });
        for (const privateText of [encoded, 'Dear singer', '歌', author])
          expect(JSON.stringify(result) + logs.text()).not.toContain(
            privateText,
          );
      }
    }
    expect(gate).not.toHaveBeenCalled();
    expect(mail.sent).toHaveLength(0);
    expect(await events(ORG_A)).toEqual([]);
    expect(await events(ORG_B)).toEqual([]);
  },
);

dbTest(
  'preview and test send reject invalid Unicode or NUL produced by Liquid before sending',
  async ({ freshDb }) => {
    const { admin, events, logs, deps } = await setup(freshDb);
    const gate = vi.spyOn(deps.orgMailer, 'send');
    const secret = canary('source');
    for (const [part, literal] of [
      ['subject', '{{ "\\ud800" }}'],
      ['body', '{{ "\\u0000" }}'],
    ] as const) {
      const draft = { ...render.template, [part]: secret + literal };
      const { id } = MessageTemplate.parse(
        await (await admin(list, post({ ...draft, name: part }))).json(),
      );
      for (const template of [draft, { id }]) {
        for (const route of [preview, send]) {
          const res = await admin(route, post({ ...render, template }));
          expect(res.status).toBe(422);
          const problem: unknown = await res.json();
          expect(problem).toMatchObject({
            type: problemTypeUri('command-rejected'),
            code: 'invalid_template',
            details: { issues: [{ part, code: 'syntax', line: 1, column: 1 }] },
          });
          expectNoCanaries([problem, logs.text()], [secret]);
        }
      }
    }
    expect(gate).not.toHaveBeenCalled();
    expect(await events(ORG_A)).toEqual([]);
  },
);

dbTest(
  'invalid envelope data and transport errors remain internal failures',
  async ({ freshDb }) => {
    const { app, db, deps, logs, events } = await setup(freshDb);
    const live = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    const gate = vi
      .spyOn(deps.orgMailer, 'send')
      .mockRejectedValueOnce(new MailSendError('invalid_message'));
    const invalidAddress = canary('address');
    for (const badAddress of [false, true]) {
      if (badAddress)
        await asTenant(db, ORG_B, () =>
          db.query(
            'update org_person set email=$1 where org_id=$2 and person_id=$3',
            [invalidAddress, ORG_B, ADMIN],
          ),
        );
      const res = await live(send, post(foreign));
      expect(res.status).toBe(500);
      const problem: unknown = await res.json();
      expect(problem).toMatchObject({ type: problemTypeUri('internal-error') });
      expectNoCanaries([problem, logs.text()], [invalidAddress]);
    }
    expect(gate).toHaveBeenCalledTimes(1);
    expect(await events(ORG_B)).toEqual([]);
  },
);

dbTest(
  'preview renders saved and draft messages, uses the pretend RSVP and rejects test sends during time travel',
  async ({ freshDb }) => {
    const { admin, create, events, mail } = await setup(freshDb);
    const { id } = await create();
    const expected = {
      subject: 'Synthetic rehearsal 1',
      text: 'Hello **Al**! RSVP=maybe',
      html: '<p>Hello <strong>Al</strong>! RSVP=maybe</p>\n',
    };
    for (const template of [draft, { id }]) {
      const req = { ...render, template };
      const now = await admin(preview, post(req));
      expect(now.status).toBe(200);
      expect(await now.json()).toEqual(expected);
      const past = await admin(preview, post(req, travel));
      expect(past.status).toBe(200);
      expect(await past.json()).toEqual({
        ...expected,
        text: expected.text.replace('maybe', ''),
        html: expected.html.replace('maybe', ''),
      });
      const refused = await admin(send, post(req, travel));
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({
        type: problemTypeUri('time-travel-read-only'),
      });
    }
    expect(await events(ORG_A)).toEqual([]);
    expect(mail.sent).toEqual([]);
  },
);

dbTest(
  'preview and test send require matching subject kinds and tenant-owned IDs',
  async ({ freshDb }) => {
    const { app, admin, mail, events } = await setup(freshDb);
    const other = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    const { id } = MessageTemplate.parse(
      await (await other(list, post(input))).json(),
    );
    const production = { type: 'production', id: ORG_A_PRODUCTIONS.winter };
    const recurring = {
      orgPersonId: MEMBER_ORG_PERSON,
      template: {
        kind: 'recurring',
        subject: 'Reminder',
        body: '{{ context_production.name }}',
      },
      contextProductionId: production.id,
    };
    const relative = {
      orgPersonId: MEMBER_ORG_PERSON,
      template: {
        kind: 'production_start_relative',
        subject: 'Reminder',
        body: '{{ production.name }}',
      },
      subject: production,
    };
    for (const req of [recurring, relative]) {
      const res = await admin(preview, post(req));
      expect(RenderedPreview.parse(await res.json()).text).toBe(
        'Synthetic Winter Concert',
      );
    }
    for (const route of [preview, send]) {
      for (const invalid of [
        { ...render, subject: production },
        { ...render, subject: undefined },
        { ...render, contextProductionId: production.id },
        { ...relative, subject: render.subject },
        { ...recurring, subject: production },
      ])
        expect((await admin(route, post(invalid))).status).toBe(422);
      for (const missing of [
        { ...render, template: { id } },
        { ...render, orgPersonId: foreign.orgPersonId },
        { ...render, subject: foreign.subject },
        {
          ...relative,
          subject: { ...production, id: ORG_B_PRODUCTIONS.winter },
        },
        { ...recurring, contextProductionId: ORG_B_PRODUCTIONS.winter },
      ])
        expect((await admin(route, post(missing))).status).toBe(404);
    }
    expect(mail.sent).toEqual([]);
    expect(await events(ORG_A)).toEqual([]);
  },
);

dbTest(
  'merge catalogs expose only sorted editor fields, including list items',
  async ({ freshDb }) => {
    const { admin } = await setup(freshDb);
    const res = await admin(catalogs);
    expect(res.status).toBe(200);
    interface Field {
      path: string;
      item?: Field[];
    }
    const data = (await res.json()) as {
      items: { kind: string; version: number; fields: Field[] }[];
    };
    expect(data.items.map((row) => row.kind)).toEqual(TEMPLATE_KINDS);
    const check = (fields: Field[]) => {
      const paths = fields.map((f) => f.path);
      expect(paths).toEqual(paths.toSorted());
      for (const field of fields) {
        expect(Object.keys(field).sort()).toEqual([
          'description',
          ...(field.item ? ['item'] : []),
          'path',
          ...(field.path === 'recipient.unanswered_events'
            ? ['skipRecipientIfEmpty']
            : []),
          'type',
        ]);
        if (field.item) check(field.item);
      }
    };
    for (const row of data.items) {
      expect(row.version).toBe(1);
      check(row.fields);
      if (row.kind !== 'event_relative')
        expect(row.fields.some((field) => field.item?.length)).toBe(true);
    }
    expect(await (await admin(catalogs)).json()).toEqual(data);
  },
);

dbTest(
  'test sends use the notification domain and enforce the provider’s org-specific sender policy',
  async ({ freshDb }) => {
    const { app, admin, mail, events } = await setup(
      freshDb,
      { notifyMailDomain: 'notify.example.test' },
      ['mail.example.test', 'org-a.notify.example.test'],
    );
    expect(
      (await admin('mail-allowlist', post({ address: author }))).status,
    ).toBe(201);
    const accepted = await admin(send, post(render));
    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({
      outcome: 'sent',
      capturedMailId: null,
    });

    const live = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    const refused = await live(send, post(foreign));
    expect(refused.status).toBe(500);
    expect(await refused.json()).toMatchObject({
      type: problemTypeUri('internal-error'),
    });
    expect(await events(ORG_B)).toEqual([]);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.mail.from).toEqual({
      name: 'Synthetic Org A via Tactus',
      address: 'notify@org-a.notify.example.test',
    });
  },
);

dbTest(
  'without a notification domain, previews work and test sends cannot use the login domain',
  async ({ freshDb }) => {
    const { app, admin, deps, events, mail } = await setup(freshDb, {});
    const gate = vi.spyOn(deps.orgMailer, 'send');
    const live = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    for (const [request, body, orgId] of [
      [admin, render, ORG_A],
      [live, foreign, ORG_B],
    ] as const) {
      expect((await request(preview, post(body))).status).toBe(200);
      const res = await request(send, post(body));
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({
        type: problemTypeUri('internal-error'),
      });
      expect(await events(orgId)).toEqual([]);
    }
    expect(gate).not.toHaveBeenCalled();
    expect(mail.sent).toEqual([]);
  },
);

dbTest(
  'live test sends only address the author, reject recipient overrides and require an org email',
  async ({ freshDb }) => {
    const { app, mail, db, events, logs } = await setup(freshDb);
    const live = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    for (const key of ['to', 'cc', 'bcc', 'replyTo']) {
      expect(
        (await live(send, post({ ...foreign, [key]: [{ address: member }] })))
          .status,
      ).toBe(422);
    }
    const res = await live(send, post(foreign));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ outcome: 'sent', capturedMailId: null });
    expect(mail.sent).toHaveLength(1);
    const recorded = mail.sent[0];
    if (!recorded) throw new Error('Expected recording');
    const rendered = RenderedPreview.parse(
      await (await live(preview, post(foreign))).json(),
    );
    expect(recorded.mail).toEqual({
      ...rendered,
      subject: '[Test] ' + rendered.subject,
      origin: { kind: 'org', orgId: ORG_B },
      stream: 'transactional',
      from: {
        name: 'Synthetic Org B via Tactus',
        address: 'notify@org-b.mail.example.test',
      },
      replyTo: [],
      to: [{ address: author }],
      headers: { 'Auto-Submitted': 'auto-generated' },
      tags: { category: 'reminders' },
    });
    expect(JSON.stringify(await decodeMime(recorded.raw))).not.toContain(
      member,
    );
    await asTenant(db, ORG_B, () =>
      db.query(
        'update org_person set email=null where org_id=$1 and person_id=$2',
        [ORG_B, ADMIN],
      ),
    );
    const refused = await live(send, post(foreign));
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'no_email_address',
    });
    expect(await events(ORG_B)).toEqual([
      { payload: { templateId: null, outcome: 'sent' } },
    ]);
    expect(mail.sent).toHaveLength(1);
    expect(logs.text()).not.toContain(author);
  },
);

dbTest(
  'invariant 10: template previews, evaluation captures, allowlisted mail and logs exclude sensitive person fields',
  async ({ freshDb }) => {
    const { admin, create, mail, db, logs, events } = await setup(freshDb);
    const { id } = await create();
    const sensitive = sensitiveColumns(schema).filter((c) =>
      ['person', 'org_person'].includes(c.table),
    );
    expect(sensitive.map((c) => c.name)).toEqual(['custom']);
    const secret = canary('medical');
    await asTenant(db, ORG_A, async () => {
      const planted = await db.query(
        'update org_person set custom=$1 where org_id=$2 returning custom',
        [{ medical: secret }, ORG_A],
      );
      expect(JSON.stringify(planted.rows)).toContain(secret);
      await db.query(
        'update org_person set preferred_name=$1 where org_id=$2 and id=$3',
        [
          '<script>alert(1)</script> [x](https://evil.example)',
          ORG_A,
          MEMBER_ORG_PERSON,
        ],
      );
    });
    const body = post({ ...render, template: { id } });
    const rendered = RenderedPreview.parse(
      await (await admin(preview, body)).json(),
    );
    expect(rendered.html).toContain('&lt;script&gt;');
    expect(rendered.html).not.toMatch(/<(script|a )/);
    const captured = await admin(send, body);
    expect(captured.status).toBe(202);
    const result = (await captured.json()) as { capturedMailId: string };
    expect(result).toMatchObject({ outcome: 'captured' });
    const row = (await (
      await admin('captured-mail/' + result.capturedMailId)
    ).json()) as unknown;
    expect(row).toMatchObject({
      origin: 'notification',
      originId: id,
      idempotencyKey: null,
      intendedRecipients: [author],
      replyTo: [],
      subject: '[Test] ' + rendered.subject,
      textBody: rendered.text,
      htmlBody: rendered.html,
    });
    expect(mail.sent).toHaveLength(0);
    expect(
      (await admin('mail-allowlist', post({ address: author }))).status,
    ).toBe(201);
    expect(await (await admin(send, body)).json()).toEqual({
      outcome: 'sent',
      capturedMailId: null,
    });
    expect(mail.sent).toHaveLength(1);
    const recorded = mail.sent[0];
    if (!recorded) throw new Error('Expected recording');
    expect(recorded.mail.to).toEqual([{ address: author }]);
    const emitted = await events(ORG_A);
    expect(emitted).toHaveLength(2);
    for (const outcome of ['captured', 'sent'])
      expect(emitted).toContainEqual({ payload: { templateId: id, outcome } });
    expectNoCanaries(
      [
        rendered,
        row,
        recorded.mail,
        await decodeMime(recorded.raw),
        emitted,
        logs.text(),
        logs.records(),
      ],
      [secret],
    );
    expect(logs.text()).not.toContain(author);
  },
);

async function expectLimited(res: Response, seconds: number) {
  expect(res.status).toBe(429);
  expect(await res.json()).toMatchObject({
    type: problemTypeUri('rate-limited'),
  });
  expect(res.headers.get('Retry-After')).toBe(String(seconds));
  expect(res.headers.get('RateLimit-Policy')).toBe(
    '"message-template-test-send";q=10;w=3600',
  );
  expect(res.headers.get('RateLimit')).toBe(
    '"message-template-test-send";a=0;w=' + String(seconds),
  );
}

dbTest(
  'ten captures block the eleventh test send for an hour per author and org, without limiting previews',
  async ({ freshDb }) => {
    const { app, admin, clock, events, pool, mail } = await setup(freshDb);
    await runCommand(
      pool,
      {
        ...timeContext(clock, null),
        orgId: ORG_A,
        actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
        source: 'admin',
        requestId: uuidv7(clock),
      },
      grantRoleCommand,
      { orgPersonId: MEMBER_ORG_PERSON, role: 'org_admin' },
    );
    const other = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const live = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    for (let i = 0; i < 10; i++)
      expect((await admin(send, post(render))).status).toBe(202);
    expect(mail.sent).toHaveLength(0);
    expect(await events(ORG_A)).toEqual(
      Array(10).fill({ payload: { templateId: null, outcome: 'captured' } }),
    );
    // Both limits apply now. A new token in six minutes cannot free a send slot.
    await expectLimited(await admin(send, post(render)), 3600);
    expect((await admin(preview, post(render))).status).toBe(200);
    expect((await live(send, post(foreign))).status).toBe(202);
    expect((await other(send, post(render))).status).toBe(202);
    const now = vi.spyOn(clock, 'now');
    now.mockReturnValue(SYNTHETIC_NOW.add({ minutes: 6 }));
    await expectLimited(await admin(send, post(render)), 3240);
    const boundary = SYNTHETIC_NOW.add({ hours: 1 });
    now.mockReturnValue(boundary.subtract({ microseconds: 1 }));
    await expectLimited(await admin(send, post(render)), 1);
    expect(await events(ORG_A)).toHaveLength(11);
    now.mockReturnValue(boundary);
    expect((await admin(send, post(render))).status).toBe(202);
    expect(await events(ORG_A)).toHaveLength(12);
    expect(mail.sent).toHaveLength(1);
  },
);

dbTest(
  'a rolling-limit refusal that spends the last token waits for the next refill',
  async ({ freshDb }) => {
    const { admin, clock, events } = await setup(freshDb);
    expect((await admin(send, post(render))).status).toBe(202);
    const now = vi.spyOn(clock, 'now');
    now.mockReturnValue(SYNTHETIC_NOW.add({ minutes: 58 }));
    for (let i = 0; i < 9; i++)
      expect((await admin(send, post(render))).status).toBe(202);
    // The first send expires in two minutes, but the next token takes six.
    await expectLimited(await admin(send, post(render)), 360);
    now.mockReturnValue(SYNTHETIC_NOW.add({ minutes: 60 }));
    await expectLimited(await admin(send, post(render)), 240);
    expect(await events(ORG_A)).toHaveLength(10);
    now.mockReturnValue(SYNTHETIC_NOW.add({ minutes: 64 }));
    expect((await admin(send, post(render))).status).toBe(202);
    expect(await events(ORG_A)).toHaveLength(11);
  },
);

dbTest(
  'failed attempts spend tokens but leave the rolling send window open after the 360-second refill',
  async ({ freshDb }) => {
    const { admin, clock, events } = await setup(freshDb);
    const invalid = post({
      ...render,
      template: { ...draft, body: '{{ recipient.custom }}' },
    });
    for (let i = 0; i < 10; i++)
      expect((await admin(send, invalid)).status).toBe(422);
    await expectLimited(await admin(send, post(render)), 360);
    const now = vi.spyOn(clock, 'now');
    now.mockReturnValue(SYNTHETIC_NOW.add({ seconds: 359 }));
    await expectLimited(await admin(send, post(render)), 1);
    expect(await events(ORG_A)).toHaveLength(0);
    now.mockReturnValue(SYNTHETIC_NOW.add({ seconds: 360 }));
    expect((await admin(send, post(render))).status).toBe(202);
    expect(await events(ORG_A)).toHaveLength(1);
  },
);

dbTest(
  'concurrent test sends with enough attempt tokens cannot share the final slot',
  async ({ freshDb }) => {
    const { app, clock, mail, events } = await setup(freshDb);
    const live = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    for (let i = 0; i < 9; i++)
      expect((await live(send, post(foreign))).status).toBe(202);
    // Four attempt tokens, one remaining send. The other calls must see the winner's commit.
    vi.spyOn(clock, 'now').mockReturnValue(SYNTHETIC_NOW.add({ minutes: 18 }));
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        Promise.resolve(live(send, post(foreign))),
      ),
    );
    expect(results.filter((res) => res.status === 202)).toHaveLength(1);
    for (const res of results)
      if (res.status !== 202) await expectLimited(res, 2520);
    expect(await events(ORG_B)).toHaveLength(10);
    expect(mail.sent).toHaveLength(10);
  },
);
