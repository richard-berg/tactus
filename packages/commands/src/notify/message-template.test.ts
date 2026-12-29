import { schema } from '@tactus/db';
import { dbTest } from '@tactus/test-db';
import {
  ORG_A,
  ORG_A_PEOPLE,
  ORG_B,
  PERSON_LINKED,
  PERSON_UNLINKED,
  seedTaxonomy,
  SYNTHETIC_NOW,
} from '@tactus/test-db/fixtures';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { defineCommand } from '../define.ts';
import { commands } from '../registry.ts';
import { runCommand, withReadTransaction } from '../run.ts';
import { context } from '../testing/fixtures.ts';
import {
  createMessageTemplateCommand as create,
  updateMessageTemplateCommand as update,
  deleteMessageTemplateCommand as remove,
} from './message-template.ts';

import { testSendMessageTemplateCommand as send } from './template-preview.ts';

const admin = context({
  orgId: ORG_A,
  actor: { kind: 'person', id: PERSON_LINKED },
});
const input = {
  name: 'Winter reminder',
  kind: 'event_relative',
  subject: '{{ event.title }}',
  body: 'Hi {{ recipient.first_name }}',
};

test('all template commands are in the invariant 16 registry', () => {
  for (const command of [create, update, remove, send])
    expect(commands).toContain(command);
});

dbTest(
  'commands compile, enforce tenant uniqueness, preserve kind, and emit ID-only changes exactly once',
  async ({ freshDb }) => {
    await seedTaxonomy(await freshDb.migrator());
    const pool = freshDb.appPool();
    const { templateId } = await runCommand(pool, admin, create, input);
    const read = () =>
      withReadTransaction(pool, admin, (tx) =>
        tx.select().from(schema.messageTemplate),
      );
    expect(await read()).toMatchObject([
      {
        ...input,
        id: templateId,
        orgId: ORG_A,
        catalogVersion: 1,
        updatedAt: SYNTHETIC_NOW,
      },
    ]);
    await expect(runCommand(pool, admin, create, input)).rejects.toMatchObject({
      code: 'name_taken',
    });
    const other = { ...admin, orgId: ORG_B };
    expect(
      await withReadTransaction(pool, other, (tx) =>
        tx.select().from(schema.messageTemplate),
      ),
    ).toEqual([]);
    await expect(
      runCommand(pool, other, update, { templateId, name: 'Other' }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      runCommand(pool, other, remove, { templateId }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await runCommand(pool, other, create, input);
    await expect(
      runCommand(pool, admin, update, { templateId, kind: 'recurring' }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(
      runCommand(pool, admin, update, {
        templateId,
        body: '{{ event.medical }}',
      }),
    ).rejects.toMatchObject({ code: 'invalid_template' });
    expect(
      await runCommand(pool, admin, update, { templateId, body: input.body }),
    ).toEqual({ changed: false, template: (await read())[0] });
    const patch = { templateId, name: 'New', body: '{{ recipient.rsvp }}' };
    expect(await runCommand(pool, admin, update, patch)).toEqual({
      changed: true,
      template: (await read())[0],
    });
    expect(await read()).toMatchObject([
      {
        id: templateId,
        name: patch.name,
        body: patch.body,
        subject: input.subject,
        kind: input.kind,
        catalogVersion: 1,
      },
    ]);
    await runCommand(pool, admin, remove, { templateId });
    expect(await read()).toEqual([]);
    await expect(
      runCommand(pool, admin, remove, { templateId }),
    ).rejects.toMatchObject({ code: 'not_found' });
    const events = await withReadTransaction(pool, admin, (tx) =>
      tx
        .select({
          type: schema.domainEvent.type,
          payload: schema.domainEvent.payload,
        })
        .from(schema.domainEvent),
    );
    expect(events).toHaveLength(3);
    expect(events).toEqual(
      expect.arrayContaining([
        {
          type: 'message_template.created',
          payload: { templateId, kind: input.kind },
        },
        { type: 'message_template.changed', payload: { templateId } },
        { type: 'message_template.deleted', payload: { templateId } },
      ]),
    );
  },
);

dbTest(
  'comms:write and time travel guard every command, and rename collisions reject',
  async ({ freshDb }) => {
    await seedTaxonomy(await freshDb.migrator());
    const pool = freshDb.appPool();
    const { templateId } = await runCommand(pool, admin, create, input);
    await runCommand(pool, admin, create, { ...input, name: 'Other' });
    await expect(
      runCommand(pool, admin, update, { templateId, name: 'Other' }),
    ).rejects.toMatchObject({ code: 'name_taken' });
    const denied = context({
      orgId: ORG_A,
      actor: { kind: 'person', id: PERSON_UNLINKED },
    });
    const travel = { ...admin, timeTravel: { instant: SYNTHETIC_NOW } };
    for (const [ctx, code] of [
      [denied, 'forbidden'],
      [travel, 'time_travel_active'],
    ] as const) {
      await expect(runCommand(pool, ctx, create, input)).rejects.toMatchObject({
        code,
      });
      await expect(
        runCommand(pool, ctx, update, { templateId }),
      ).rejects.toMatchObject({ code });
      await expect(
        runCommand(pool, ctx, send, {
          template: { id: templateId },
          orgPersonId: ORG_A_PEOPLE[1]?.id,
        }),
      ).rejects.toMatchObject({ code });
      await expect(
        runCommand(pool, ctx, remove, { templateId }),
      ).rejects.toMatchObject({ code });
    }
  },
);

dbTest(
  'invariant 21: create rejects undeclared and dynamic reads, forbidden tags and filters with locations',
  async ({ freshDb }) => {
    await seedTaxonomy(await freshDb.migrator());
    const pool = freshDb.appPool();
    for (const bad of [
      { name: '' },
      { name: 'a'.repeat(121) },
      { subject: '' },
      { subject: 'a'.repeat(501) },
      { kind: 'system' },
      { body: '\u0000' },
    ]) {
      await expect(
        runCommand(pool, admin, create, { ...input, ...bad }),
      ).rejects.toMatchObject({ code: 'invalid_input' });
    }
    await expect(
      runCommand(pool, admin, create, { ...input, body: 'x'.repeat(20001) }),
    ).rejects.toMatchObject({
      code: 'invalid_template',
      problemDetails: { issues: [{ code: 'too_large', part: 'body' }] },
    });
    const cases = {
      unknown_field: [
        'recipient',
        'recipient.attendance_note',
        'event.leave_reason',
        'recipient.custom.medical',
      ].map((path) => '{{ ' + path + ' }}'),
      dynamic_access: ['{{ recipient[k] }}'],
      forbidden_tag: [
        'include',
        'render',
        'layout',
        'block',
        'raw',
        'tablerow',
        'cycle',
        'increment',
        'decrement',
      ].map((tag) => '{% ' + tag + " 'x' %}"),
      unknown_filter: ['date', 'sample', 'unknown', 't'].map(
        (filter) => '{{ now | ' + filter + ' }}',
      ),
      syntax: ['{% if now %}'],
    };
    for (const [code, candidates] of Object.entries(cases))
      for (const body of candidates) {
        await expect(
          runCommand(pool, admin, create, { ...input, body: 'Hello\n' + body }),
          body,
        ).rejects.toMatchObject({
          code: 'invalid_template',
          status: 422,
          problemDetails: {
            issues: [
              {
                code,
                part: 'body',
                line: 2,
                column:
                  body.startsWith('{{') && code !== 'unknown_filter' ? 4 : 1,
              },
            ],
          },
        });
      }
    expect(
      await withReadTransaction(pool, admin, (tx) =>
        tx.select().from(schema.messageTemplate),
      ),
    ).toEqual([]);
  },
);

dbTest(
  'mixed-case tenant and template IDs serialize concurrent partial updates',
  async ({ freshDb }) => {
    await seedTaxonomy(await freshDb.migrator());
    const pool = freshDb.appPool();
    const { templateId } = await runCommand(pool, admin, create, input);
    const written = Promise.withResolvers<undefined>();
    const holdFirst = defineCommand({
      ...update,
      async handler(tx, ctx, patch) {
        const result = await update.handler(tx, ctx, patch);
        written.resolve(undefined);
        await expect
          .poll(
            async () =>
              (
                await tx.execute(sql`
        select locktype from pg_locks
        where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
      `)
              ).rows,
            { timeout: 5000 },
          )
          .toEqual([{ locktype: 'advisory' }]);
        return result;
      },
    });
    await Promise.all([
      runCommand(pool, admin, holdFirst, {
        templateId,
        subject: 'New subject',
      }),
      written.promise.then(() =>
        runCommand(pool, { ...admin, orgId: ORG_A.toUpperCase() }, update, {
          templateId: templateId.toUpperCase(),
          body: 'New body',
        }),
      ),
    ]);
    expect(
      await withReadTransaction(pool, admin, (tx) =>
        tx.select().from(schema.messageTemplate),
      ),
    ).toMatchObject([{ subject: 'New subject', body: 'New body' }]);
  },
);

dbTest(
  'test send rejects recipient overrides and rolls back on mailer failure',
  async ({ freshDb }) => {
    await seedTaxonomy(await freshDb.migrator());
    const pool = freshDb.appPool();
    const request = {
      template: {
        kind: 'recurring',
        subject: 'Reminder',
        body: 'Hello {{ recipient.first_name }}',
      },
      orgPersonId: ORG_A_PEOPLE[1]?.id,
    };
    const failure = new Error('Recording mail failed');
    const options = {
      templateTestMail: {
        appOrigin: 'https://app.example.org',
        mailDomain: 'mail.example.org',
        send: () => Promise.reject(failure),
      },
    };
    await expect(
      runCommand(
        pool,
        admin,
        send,
        { ...request, to: 'other@example.org' },
        options,
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(runCommand(pool, admin, send, request, options)).rejects.toBe(
      failure,
    );
    expect(
      await withReadTransaction(pool, admin, (tx) =>
        tx.select().from(schema.domainEvent),
      ),
    ).toEqual([]);
  },
);
