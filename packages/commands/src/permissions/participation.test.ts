import { FixedClock } from '@tactus/clock';
import { schema } from '@tactus/db';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_A_AUDITIONS,
  ORG_A_AUDITION_STAGES,
  ORG_A_EVENTS,
  ORG_A_GROUPS,
  ORG_A_LEAVES,
  ORG_A_PRODUCTIONS,
  ORG_A_SEASON_STARTS,
  ORG_B,
  ORG_B_EVENTS,
  ORG_B_LEAVES,
  ORG_B_PEOPLE,
  ORG_B_PRODUCTIONS,
  PERSON_LINKED,
  PERSON_UNLINKED,
  SYNTHETIC_AUDITIONS,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
  seedAuditions,
  seedLeave,
  seedTaxonomy,
} from '@tactus/test-db/fixtures';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, vi } from 'vitest';
import { defineCommand } from '../define.ts';
import { CommandForbidden, CommandNotFound } from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { context } from '../testing/fixtures.ts';
import {
  alto,
  bass,
  createAudition,
  createEvent,
  mark,
  participationCases,
  rehearsal,
  request,
  rsvp,
  tenor,
  winter,
} from '../testing/participation.ts';

function registered(type: string) {
  const command = commands.find((c) => c.type === type);
  if (!command) throw new Error('Unregistered command');
  return command;
}

const inOrg = (id: string, at = SYNTHETIC_NOW) =>
  context({
    orgId: ORG_A,
    actor: { kind: 'person', id },
    clock: new FixedClock(at),
  });

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  await seedLeave(migrator);
  await seedAuditions(migrator);
  const pool = freshDb.appPool();
  const run = (id: string, type: string, input: unknown, at = SYNTHETIC_NOW) =>
    runCommand(pool, inOrg(id, at), registered(type), input);
  const operator = (type: string, input: unknown) =>
    run(SYNTHETIC_OPERATOR, type, input);
  const member = (type: string, input: unknown, at = SYNTHETIC_NOW) =>
    run(PERSON_UNLINKED, type, input, at);
  await operator('org_person.link', {
    orgPersonId: bass,
    personId: PERSON_UNLINKED,
    sharedFields: [],
  });
  const grant = (role: string, scope = {}) =>
    operator('role.grant', { role, orgPersonId: bass, ...scope });
  const db = drizzle({ client: migrator });
  const snapshot = () =>
    asTenant(migrator, ORG_A, async () => ({
      attendance: await db
        .select()
        .from(schema.attendance)
        .where(eq(schema.attendance.orgId, ORG_A))
        .orderBy(schema.attendance.id),
      leaves: await db
        .select()
        .from(schema.leave)
        .where(eq(schema.leave.orgId, ORG_A))
        .orderBy(schema.leave.id),
      auditions: await db
        .select()
        .from(schema.audition)
        .where(eq(schema.audition.orgId, ORG_A))
        .orderBy(schema.audition.id),
      productions: await db
        .select()
        .from(schema.production)
        .where(eq(schema.production.orgId, ORG_A))
        .orderBy(schema.production.id),
      events: await db
        .select()
        .from(schema.event)
        .where(eq(schema.event.orgId, ORG_A))
        .orderBy(schema.event.id),
      audit: await db.$count(schema.auditLog, eq(schema.auditLog.orgId, ORG_A)),
      emitted: await db.$count(
        schema.domainEvent,
        eq(schema.domainEvent.orgId, ORG_A),
      ),
    }));
  return { run, operator, member, grant, pool, migrator, db, snapshot };
}

for (const role of [
  'operator',
  'org_admin',
  'member',
  'production_manager',
  'section_leader',
  'membership_coordinator',
] as const) {
  dbTest(
    `schedule and participation commands as ${role}`,
    async ({ freshDb }) => {
      const { run, grant } = await seeded(freshDb);
      const id =
        role === 'operator'
          ? SYNTHETIC_OPERATOR
          : role === 'org_admin'
            ? PERSON_LINKED
            : PERSON_UNLINKED;
      if (role === 'production_manager')
        await grant(role, { productionId: winter });
      if (role === 'section_leader' || role === 'membership_coordinator')
        await grant(role);
      for (const [type, [, input]] of Object.entries(participationCases)) {
        const allowed =
          role === 'operator' ||
          role === 'org_admin' ||
          (role === 'production_manager' &&
            (type.startsWith('event.') ||
              type.startsWith('roster.') ||
              type === 'production.update' ||
              type === 'production.transition')) ||
          (role === 'section_leader' &&
            (type.startsWith('leave.') ||
              type === 'rsvp.record' ||
              type === 'attendance.record')) ||
          (role === 'membership_coordinator' && type.startsWith('audition.'));
        const result = run(id, type, input);
        if (allowed) await result;
        else
          await expect(result, type).rejects.toBeInstanceOf(CommandForbidden);
      }
    },
  );
}

dbTest(
  'self-service follows the current tenant link, including reasons, and never grants decisions or attendance',
  async ({ freshDb }) => {
    const { member } = await seeded(freshDb);
    const own = bass.toUpperCase();
    await expect(member('rsvp.record', rsvp(own))).resolves.toEqual({
      outcome: 'applied',
    });
    const { leaveId } = (await member('leave.request', {
      ...request(own),
      leaveReason: canary('leave'),
    })) as { leaveId: string };
    for (const [type, input] of Object.entries({
      'rsvp.record': {
        ...rsvp(alto),
        source: 'self',
        personId: PERSON_UNLINKED,
      },
      'leave.request': request(alto),
      'leave.withdraw': {
        leaveId: ORG_A_LEAVES.tenorRequested,
        orgPersonId: bass,
      },
      'leave.approve': { leaveId },
      'leave.deny': { leaveId },
      'attendance.record': mark(own),
    }))
      await expect(member(type, input), type).rejects.toBeInstanceOf(
        CommandForbidden,
      );
    await expect(member('leave.withdraw', { leaveId })).resolves.toEqual({
      marksRemoved: 0,
    });
  },
);

dbTest(
  'a manual section leader checks the affected person at wall time for notes, RSVP and every leave transition',
  async ({ freshDb }) => {
    const { member, operator, grant } = await seeded(freshDb);
    const { roleAssignmentId } = (await grant('section_leader', {
      scopeGroupId: ORG_A_GROUPS.socialEmails,
    })) as { roleAssignmentId: string };
    const secret = canary('reason');
    await member('rsvp.record', rsvp(alto));
    await member('attendance.record', {
      ...mark(alto),
      attendanceNote: secret,
    });
    await member('attendance.record', { ...mark(alto), attendanceNote: null });
    const { leaveId } = (await member('leave.request', {
      ...request(alto),
      leaveReason: secret,
    })) as { leaveId: string };
    for (const type of ['leave.approve', 'leave.deny', 'leave.withdraw']) {
      await expect(
        member(type, {
          leaveId: ORG_A_LEAVES.tenorRequested,
          orgPersonId: alto,
        }),
      ).rejects.toBeInstanceOf(CommandForbidden);
    }
    await member('leave.approve', { leaveId });
    await member('leave.deny', { leaveId });
    await member(
      'leave.withdraw',
      await operator('leave.request', request(alto)),
    );
    await expect(
      member('attendance.record', mark(tenor)),
    ).rejects.toBeInstanceOf(CommandForbidden);
    const expired = ORG_A_SEASON_STARTS['2027-28'];
    const backdated = { ...mark(alto), recordedAt: SYNTHETIC_NOW.toString() };
    await expect(
      member('attendance.record', backdated, expired),
    ).rejects.toBeInstanceOf(CommandForbidden);
    const end = SYNTHETIC_NOW.add({ seconds: 1 });
    await operator('role.revoke', { roleAssignmentId, at: end.toString() });
    await expect(
      member('attendance.record', backdated, end),
    ).rejects.toBeInstanceOf(CommandForbidden);
  },
);

dbTest(
  'live expression scope overrides stale membership in both directions and a broken expression fails closed',
  async ({ freshDb }) => {
    const { member, operator, grant, migrator, db } = await seeded(freshDb);
    const groupId = ORG_A_GROUPS.expression;
    await operator('group.set_expression', {
      groupId,
      expression: { version: 1, root: { kind: 'people', ids: [tenor] } },
    });
    await grant('section_leader', { scopeGroupId: groupId });
    const setExpression = (id: string) =>
      asTenant(migrator, ORG_A, () =>
        db
          .update(schema.personGroup)
          .set({
            expression: { version: 1, root: { kind: 'people', ids: [id] } },
          })
          .where(
            and(
              eq(schema.personGroup.orgId, ORG_A),
              eq(schema.personGroup.id, groupId),
            ),
          ),
      );
    await setExpression(alto);
    await member('attendance.record', mark(alto));
    await expect(
      member('attendance.record', mark(tenor)),
    ).rejects.toBeInstanceOf(CommandForbidden);
    const secret = canary('audience');
    await setExpression(secret);
    const log = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    try {
      const error: unknown = await member('attendance.record', {
        ...mark(alto),
        attendanceNote: secret,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(CommandForbidden);
      expectNoCanaries([error, log.mock.calls], [secret]);
      expect(log.mock.calls).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  },
);

dbTest(
  'an audition ID resolves to the applicant, even with a caller-supplied person, and a coordinator can clear notes in scope',
  async ({ freshDb }) => {
    const { member, grant } = await seeded(freshDb);
    await grant('membership_coordinator', {
      scopeGroupId: ORG_A_GROUPS.socialEmails,
    });
    const auditionId = ORG_A_AUDITIONS.altoChorus;
    await member('audition.update', {
      auditionId,
      auditionNotes: canary('audition'),
    });
    await member('audition.update', { auditionId, auditionNotes: null });
    const stage = { auditionStageDefId: ORG_A_AUDITION_STAGES.scheduled };
    await member('audition.set_stage', { auditionId, ...stage });
    for (const [type, input] of Object.entries({
      'audition.create': createAudition,
      'audition.update': {
        auditionId: ORG_A_AUDITIONS.tenorChorus,
        orgPersonId: alto,
        auditionNotes: null,
      },
      'audition.set_stage': {
        auditionId: ORG_A_AUDITIONS.tenorChorus,
        ...stage,
      },
    }))
      await expect(member(type, input), type).rejects.toBeInstanceOf(
        CommandForbidden,
      );
  },
);

dbTest(
  'a production manager cannot create standalone events, move events across scope, or edit outside rosters',
  async ({ freshDb }) => {
    const { member, grant, run } = await seeded(freshDb);
    await grant('production_manager', { productionId: winter });
    const other = ORG_A_PRODUCTIONS.gig;
    const override = participationCases['roster.set_event_override'][1];
    for (const [type, input] of [
      ['event.create', createEvent],
      ['event.create', { ...createEvent, productionId: null }],
      ['event.create', { ...createEvent, productionId: other }],
      ['event.update', { eventId: rehearsal, productionId: null }],
      ['event.update', { eventId: rehearsal, productionId: other }],
      ['production.update', { productionId: other, name: 'New title' }],
      ['production.transition', { productionId: other, to: 'confirmed' }],
      [
        'roster.set_state',
        { ...participationCases['roster.set_state'][1], productionId: other },
      ],
      [
        'roster.set_section_override',
        {
          ...participationCases['roster.set_section_override'][1],
          productionId: other,
        },
      ],
    ] as const)
      await expect(member(type, input), type).rejects.toBeInstanceOf(
        CommandForbidden,
      );
    for (const eventId of [ORG_A_EVENTS.social, ORG_A_EVENTS.gig.first]) {
      await expect(
        member('event.update', { eventId, productionId: winter }),
      ).rejects.toBeInstanceOf(CommandForbidden);
      await expect(
        member('event.set_status', { eventId, status: 'cancelled' }),
      ).rejects.toBeInstanceOf(CommandForbidden);
      await expect(
        member('roster.set_event_override', { ...override, eventId }),
      ).rejects.toBeInstanceOf(CommandForbidden);
    }
    await expect(
      run(PERSON_LINKED, 'roster.set_event_override', {
        ...override,
        eventId: ORG_A_EVENTS.social,
      }),
    ).rejects.toMatchObject({ code: 'event_not_in_production' });
    await expect(
      member('event.update', {
        eventId: rehearsal,
        productionId: winter.toUpperCase(),
      }),
    ).resolves.toMatchObject({ changed: [] });
    await grant('production_manager', { productionId: other });
    await member('event.update', { eventId: rehearsal, productionId: other });
  },
);

dbTest(
  'missing and foreign person, production, event, leave and audition targets stay hidden',
  async ({ freshDb }) => {
    const { run, grant } = await seeded(freshDb);
    await grant('production_manager', { productionId: winter });
    const missing = '01920000-0000-7000-8000-000000007f99';
    for (const foreign of [true, false]) {
      const orgPersonId = foreign ? ORG_B_PEOPLE[0]?.id : missing;
      const auditionId = foreign
        ? SYNTHETIC_AUDITIONS.find((row) => row.orgId === ORG_B)?.id
        : missing;
      if (!orgPersonId || !auditionId)
        throw new Error('Missing synthetic fixture');
      const productionId = foreign ? ORG_B_PRODUCTIONS.winter : missing;
      const eventId = foreign ? ORG_B_EVENTS.winter.rehearsal1 : missing;
      const leaveId = foreign ? ORG_B_LEAVES.linApproved : missing;
      for (const [type, input] of [
        ['production.update', { productionId, name: 'Changed' }],
        ['production.transition', { productionId, to: 'completed' }],
        ['event.create', { ...createEvent, productionId }],
        ['event.update', { eventId: rehearsal, productionId }],
        ['event.update', { eventId, title: 'Changed' }],
        ['event.set_status', { eventId, status: 'cancelled' }],
        [
          'roster.set_state',
          { ...participationCases['roster.set_state'][1], productionId },
        ],
        [
          'roster.set_event_override',
          { ...participationCases['roster.set_event_override'][1], eventId },
        ],
        [
          'roster.set_section_override',
          {
            ...participationCases['roster.set_section_override'][1],
            productionId,
          },
        ],
        ['rsvp.record', rsvp(orgPersonId)],
        ['attendance.record', mark(orgPersonId)],
        ['leave.request', request(orgPersonId)],
        ['leave.approve', { leaveId }],
        ['leave.withdraw', { leaveId }],
        ['leave.deny', { leaveId }],
        ['audition.create', { ...createAudition, orgPersonId }],
        ['audition.update', { auditionId, auditionNotes: null }],
        [
          'audition.set_stage',
          { auditionId, auditionStageDefId: ORG_A_AUDITION_STAGES.scheduled },
        ],
      ] as const)
        for (const id of [PERSON_UNLINKED, PERSON_LINKED, SYNTHETIC_OPERATOR])
          await expect(run(id, type, input), type).rejects.toBeInstanceOf(
            CommandNotFound,
          );
    }
  },
);

dbTest(
  'sensitive patches and removals cannot change state, audit or events or disclose their values',
  async ({ freshDb }) => {
    const { operator, member, grant, run, snapshot } = await seeded(freshDb);
    await grant('production_manager', { productionId: winter });
    const secret = canary('private');
    for (const entity of ['production', 'event']) {
      for (const dataClass of ['sensitive', 'directory']) {
        await operator('custom_field.define', {
          entity,
          key: dataClass,
          label: dataClass,
          type: 'text',
          dataClass,
          visibility: 'admins',
          memberEditable: false,
        });
      }
    }
    const privatePatch = { sensitive: secret };
    const production = { productionId: winter };
    const event = { eventId: rehearsal };
    const newEvent = { ...createEvent, ...production };
    const newProduction = participationCases['production.create'][1];
    await run(PERSON_LINKED, 'production.update', {
      ...production,
      custom: privatePatch,
    });
    await run(PERSON_LINKED, 'event.update', {
      ...event,
      custom: privatePatch,
    });
    await operator('attendance.record', {
      ...mark(alto),
      attendanceNote: secret,
    });
    const before = await snapshot();
    for (const value of [secret, null]) {
      const custom = { directory: 'Changed', sensitive: value };
      for (const [type, input] of Object.entries({
        'event.create': { ...newEvent, custom },
        'production.create': { ...newProduction, custom },
        'event.update': { ...event, title: 'Changed', custom },
        'production.update': { ...production, name: 'Changed', custom },
        'attendance.record': { ...mark(alto), attendanceNote: value },
        'audition.update': {
          auditionId: ORG_A_AUDITIONS.altoChorus,
          auditionNotes: value,
        },
        ...(value === null
          ? {}
          : {
              'leave.request': { ...request(alto), leaveReason: value },
              'audition.create': { ...createAudition, auditionNotes: value },
            }),
      })) {
        const error: unknown = await member(type, input).catch(
          (e: unknown) => e,
        );
        expect(error, type).toBeInstanceOf(CommandForbidden);
        expectNoCanaries(error, [secret]);
      }
    }
    expect(await snapshot()).toEqual(before);
    const custom = { directory: 'Public' };
    await member('event.create', { ...newEvent, custom });
    await member('event.update', { ...event, custom });
    await member('production.update', { ...production, custom });
    await expect(
      member('event.update', { ...event, custom: { unknown: secret } }),
    ).rejects.toMatchObject({ code: 'invalid_custom_field' });
    for (const [type, input] of Object.entries({
      'event.create': { ...newEvent, custom: privatePatch },
      'production.create': { ...newProduction, custom: privatePatch },
      'event.update': { ...event, custom: { sensitive: null } },
      'production.update': { ...production, custom: { sensitive: null } },
    }))
      await run(PERSON_LINKED, type, input);
  },
);

dbTest(
  'an uncommitted production move cannot authorize updates, cancellation or overrides under the old scope',
  async ({ freshDb }) => {
    const { member, grant, pool } = await seeded(freshDb);
    await grant('production_manager', { productionId: winter });
    const written = Promise.withResolvers<undefined>();
    const update = registered('event.update');
    const move = defineCommand({
      ...update,
      async handler(tx, ctx, input) {
        const result = await update.handler(tx, ctx, input);
        written.resolve(undefined);
        await expect
          .poll(
            async () =>
              (
                await tx.execute(sql`
                  select 1 from pg_locks
                  where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
                `)
              ).rows,
            { timeout: 5000 },
          )
          .toHaveLength(3);
        return result;
      },
    });
    const eventId = rehearsal.toUpperCase();
    const contenders = Object.entries({
      'event.update': { eventId, title: 'Too late' },
      'event.set_status': { eventId, status: 'cancelled' },
      'roster.set_event_override': {
        eventId,
        orgPersonId: alto,
        category: 'on_roster',
      },
    });
    await Promise.all([
      runCommand(pool, inOrg(PERSON_LINKED), move, {
        eventId: rehearsal,
        productionId: ORG_A_PRODUCTIONS.gig,
      }),
      ...contenders.map(async ([type, input]) => {
        await written.promise;
        await expect(member(type, input), type).rejects.toBeInstanceOf(
          CommandForbidden,
        );
      }),
    ]);
  },
);
