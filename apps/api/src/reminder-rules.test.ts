import type { components } from '@tactus/api-client';
import {
  MessageTemplate,
  ReminderRuleInput,
  ReminderTrigger,
} from '@tactus/domain';
import { dbTest } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_A_POSITIONS,
  ORG_A_ENSEMBLES,
  ORG_A_EVENT_TYPES,
  ORG_B_POSITIONS,
  ORG_B_EVENT_TYPES,
  ORG_B_ENSEMBLES,
  seedRosters,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { FixedClock } from '@tactus/clock';
import { uuidv7 } from '@tactus/db';
import { expect, expectTypeOf, test } from 'vitest';
import { z } from 'zod';
import { setupWithDb } from './fixtures/app.ts';
import {
  ADMIN,
  MEMBER,
  MEMBER_ORG_PERSON,
  orgRequest,
  seedOrgLogins,
} from './fixtures/org.ts';
import { problemTypeUri } from './problems.ts';

const list = 'reminder-rules';
const templates = 'message-templates';
const post = (data: unknown, method = 'POST') => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});
const remove = { method: 'DELETE' };

test('recurring reminders accept only production references that need no subject', () => {
  type Rule = components['schemas']['ReminderRule' | 'ReminderRuleInput'];
  type Recurring = Extract<Rule['trigger'], { kind: 'recurring' }>;
  type Ref = NonNullable<Recurring['contextProduction']>;
  expectTypeOf<Ref['kind']>().toEqualTypeOf<
    'id' | 'current' | 'next' | 'previous'
  >();
  for (const kind of ['subject', 'subjectPrevious'])
    expect(
      ReminderTrigger.safeParse({
        kind: 'recurring',
        cadence: { weekdays: [2], time: '07:30' },
        contextProduction: { kind },
      }).success,
    ).toBe(false);
});

dbTest(
  'the client can omit defaults on create and update and receives a complete recurring rule',
  async ({ freshDb }) => {
    type Rule = components['schemas']['ReminderRule'];
    type Recurring = Extract<Rule['trigger'], { kind: 'recurring' }>;
    expectTypeOf<Rule>().toEqualTypeOf<Required<Rule>>();
    expectTypeOf<Recurring['contextEventTypeIds']>().toEqualTypeOf<
      string[] | null
    >();
    await seedRosters(await seedOrgLogins(freshDb));
    const { app } = setupWithDb(freshDb);
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const template = {
      name: 'Weekly',
      kind: 'recurring',
      subject: 'Reminder',
      body: 'Example',
    };
    const saved = MessageTemplate.parse(
      await (await admin(templates, post(template))).json(),
    );
    const input = {
      name: 'Weekly',
      templateId: saved.id,
      trigger: {
        kind: 'recurring',
        cadence: { weekdays: [2], time: '07:30' },
        contextProduction: null,
      },
      audience: {
        version: 1,
        root: { kind: 'people', ids: [MEMBER_ORG_PERSON] },
      },
    } satisfies components['schemas']['ReminderRuleInput'];
    const created = await admin(list, post(input));
    expect(created.status).toBe(201);
    const row: unknown = await created.json();
    const { id } = z.object({ id: z.uuid() }).parse(row);
    expect(row).toEqual({ id, ...ReminderRuleInput.parse(input) });
    const updated = await admin(list + '/' + id, post(input, 'PUT'));
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual(row);
  },
);

dbTest(
  'reminder CRUD, cursor ties, guarded deletion, reference isolation and validation pointers',
  async ({ freshDb }) => {
    const db = await seedOrgLogins(freshDb);
    await seedRosters(db);
    const { app } = setupWithDb(freshDb);
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const other = await orgRequest(app, { personId: ADMIN, orgId: ORG_B });
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const template = {
      name: 'Synthetic',
      kind: 'event_relative',
      subject: 'Hello',
      body: 'Example',
    };
    const saved = MessageTemplate.parse(
      await (await admin(templates, post(template))).json(),
    );
    const foreign = MessageTemplate.parse(
      await (await other(templates, post(template))).json(),
    );
    const trigger = {
      kind: 'event_relative',
      offsetMinutes: -1440,
      eventTypeIds: null,
    };
    const input = {
      name: 'Synthetic',
      trigger,
      templateId: saved.id,
      audience: {
        version: 1,
        root: { kind: 'people', ids: [MEMBER_ORG_PERSON] },
      },
    };
    const created = await admin(list, post(input));
    expect(created.status).toBe(201);
    const row: unknown = await created.json();
    expect(row).toMatchObject({
      ...input,
      category: 'reminders',
      urgency: 'normal',
      capCount: 1,
      capDays: 1,
      active: true,
      replyToPositionId: null,
    });
    const { id } = z.object({ id: z.uuid() }).parse(row);
    const path = list + '/' + id;
    expect(await (await admin(path)).json()).toEqual(row);
    expect(await (await admin(list)).json()).toEqual({ items: [row] });
    const put = post({ ...input, active: false }, 'PUT');
    const updated = await admin(path, put);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ ...input, id, active: false });
    for (const [route, init] of [
      [list],
      [list, post(input)],
      [path],
      [path, put],
      [path, remove],
      [path + '/runs'],
    ] as const)
      expect((await member(route, init)).status).toBe(403);
    for (const [route, init] of [
      [path],
      [path, put],
      [path, remove],
      [path + '/runs'],
    ] as const)
      expect((await other(route, init)).status).toBe(404);
    for (const patch of [
      { templateId: foreign.id },
      { replyToPositionId: ORG_B_POSITIONS.sectionLeader },
      { trigger: { ...trigger, eventTypeIds: [ORG_B_EVENT_TYPES.rehearsal] } },
      {
        trigger: {
          kind: 'production_start_relative',
          ensembleId: ORG_B_ENSEMBLES.chorus,
          offsetMinutes: 0,
        },
      },
    ])
      expect((await admin(list, post({ ...input, ...patch }))).status).toBe(
        404,
      );
    for (const [patch, pointer] of [
      [{ trigger: { kind: 'task_due_relative' } }, '/body/trigger/kind'],
      [
        { trigger: { ...trigger, offsetMinutes: 44000 } },
        '/body/trigger/offsetMinutes',
      ],
      [
        { audience: { version: 1, root: { kind: 'people', ids: [] } } },
        '/body/audience/root/ids',
      ],
      [{ urgency: 'urgent' }, '/body/urgency'],
      [{ category: 'account_security' }, '/body/category'],
    ] as const) {
      const response = await admin(list, post({ ...input, ...patch }));
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        type: problemTypeUri('validation-failed'),
        errors: [{ pointer }],
      });
    }
    for (const [patch, code, status] of [
      [{}, 'name_taken', 409],
      [
        {
          trigger: {
            kind: 'production_start_relative',
            offsetMinutes: 0,
            ensembleId: null,
          },
        },
        'template_kind_mismatch',
        422,
      ],
      [
        {
          audience: {
            version: 1,
            root: { kind: 'inGroup', group: foreign.id },
          },
        },
        'invalid_audience',
        422,
      ],
    ] as const) {
      const response = await admin(list, post({ ...input, ...patch }));
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({
        type: problemTypeUri('command-rejected'),
        code,
      });
    }
    const deleteTemplate = () => admin(templates + '/' + saved.id, remove);
    const refusal = await deleteTemplate();
    expect(refusal.status).toBe(409);
    expect(await refusal.json()).toMatchObject({
      type: problemTypeUri('command-rejected'),
      code: 'template_in_use',
    });
    const clock = new FixedClock(SYNTHETIC_NOW);
    const runIds = [uuidv7(clock), uuidv7(clock)].sort().reverse();
    await asTenant(db, ORG_A, async () => {
      for (const runId of runIds)
        await db.query(
          "insert into reminder_run (org_id,id,rule_id,occurrence_key,subject_type,subject_id,fires_at,committed_at,outcome,recipient_count,suppressed_leave,suppressed_cap,no_address) values($1,$2,$3,$4,'event',$2,$5,$5,'nothing_to_send',0,1,2,0)",
          [ORG_A, runId, id, 'event:' + runId, SYNTHETIC_NOW.toString()],
        );
    });
    let cursor = '';
    for (const [index, runId] of runIds.entries()) {
      const response = await admin(path + '/runs?limit=1' + cursor);
      cursor = '&cursor=' + runId;
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        items: [
          {
            occurrenceKey: 'event:' + runId,
            subject: { type: 'event', id: runId },
            firesAt: SYNTHETIC_NOW.toString(),
            outcome: 'nothing_to_send',
            recipientCount: 0,
            suppressedLeave: 1,
            suppressedCap: 2,
            suppressedEmpty: 0,
            noAddress: 0,
          },
        ],
        nextCursor: index ? null : runId,
      });
    }
    expect((await admin(path, remove)).status).toBe(204);
    expect((await admin(path)).status).toBe(404);
    expect((await deleteTemplate()).status).toBe(204);
  },
);

dbTest(
  'installReminderPreset requires comms:write, checks tenant IDs and installs editable rules and templates',
  async ({ freshDb }) => {
    await seedRosters(await seedOrgLogins(freshDb));
    const { app } = setupWithDb(freshDb);
    const admin = await orgRequest(app, { personId: ADMIN, orgId: ORG_A });
    const member = await orgRequest(app, { personId: MEMBER, orgId: ORG_A });
    const path = list + '/presets';
    const nag = 'unanswered_rsvp_nag';
    expect((await member(path, post({ preset: nag }))).status).toBe(403);
    for (const [preset, overrides, status] of [
      [nag, { replyToPositionId: ORG_B_POSITIONS.sectionLeader }, 404],
      [nag, { contextEventTypeIds: [ORG_B_EVENT_TYPES.rehearsal] }, 404],
      ['welcome_new', { ensembleId: ORG_B_ENSEMBLES.chorus }, 404],
      ['welcome_new', { offsetMinutes: -259201 }, 422],
      [nag, { offsetMinutes: 1 }, 422],
      [nag, { cadence: { weekdays: [8], time: '07:30' } }, 422],
    ] as const) {
      expect((await admin(path, post({ preset, overrides }))).status).toBe(
        status,
      );
    }
    expect(await (await admin(templates)).json()).toEqual({ items: [] });
    const cadence = { weekdays: [3], time: '18:15' };
    for (const preset of [nag, 'welcome_new', 'welcome_returner']) {
      const overrides = {
        active: false,
        replyToPositionId: ORG_A_POSITIONS.sectionLeader,
        ...(preset === nag
          ? { cadence, contextEventTypeIds: [ORG_A_EVENT_TYPES.rehearsal] }
          : { ensembleId: ORG_A_ENSEMBLES.chorus, offsetMinutes: -2000 }),
      };
      const response = await admin(path, post({ preset, overrides }));
      expect(response.status).toBe(201);
      const { rule, template } = z
        .object({
          rule: ReminderRuleInput.extend({ id: z.uuid() }),
          template: MessageTemplate,
        })
        .parse(await response.json());
      expect(rule).toMatchObject({
        templateId: template.id,
        active: false,
        replyToPositionId: overrides.replyToPositionId,
        trigger:
          preset === nag
            ? {
                kind: 'recurring',
                cadence,
                contextEventTypeIds: [ORG_A_EVENT_TYPES.rehearsal],
              }
            : {
                kind: 'production_start_relative',
                ensembleId: ORG_A_ENSEMBLES.chorus,
                offsetMinutes: -2000,
              },
      });
      const { id, ...input } = rule;
      const rulePath = list + '/' + id;
      const templatePath = templates + '/' + template.id;
      expect(
        (await admin(rulePath, post({ ...input, active: true }, 'PUT'))).status,
      ).toBe(200);
      if (preset === nag) {
        const audience = {
          version: 1,
          root: {
            kind: 'roster',
            production: { kind: 'subject' },
            state: { category: 'on_roster' },
          },
        };
        const refused = await admin(
          rulePath,
          post({ ...input, audience }, 'PUT'),
        );
        expect(refused.status).toBe(422);
        expect(await refused.json()).toMatchObject({
          code: 'invalid_audience',
          details: { issues: [{ code: 'subjectRefOutsideRule' }] },
        });
      }
      expect(
        (
          await admin(
            templatePath,
            post(
              { name: template.name, subject: 'Updated', body: 'Edited' },
              'PUT',
            ),
          )
        ).status,
      ).toBe(200);
      expect((await admin(rulePath, remove)).status).toBe(204);
      expect((await admin(templatePath, remove)).status).toBe(204);
    }
  },
);
