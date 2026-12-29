import { schema } from '@tactus/db';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  ORG_A,
  ORG_A_CUSTOM_FIELDS,
  ORG_A_ENSEMBLES,
  ORG_A_GROUPS,
  ORG_A_PEOPLE,
  ORG_A_POSITIONS,
  ORG_A_SEASONS,
  ORG_A_SECTIONS,
  ORG_B_PEOPLE,
  PERSON_LINKED,
  PERSON_UNLINKED,
  SYNTHETIC_OPERATOR,
  SYNTHETIC_ROLE_ASSIGNMENTS,
  asTenant,
  seedCustomFields,
  seedTaxonomy,
} from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect, test } from 'vitest';
import { CommandForbidden, CommandNotFound } from '../errors.ts';
import { refuseImportActor } from '../import/shared.ts';
import { makeGoLiveCommand } from '../people/go-live.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { context } from '../testing/fixtures.ts';
import { participationCases } from '../testing/participation.ts';
import {
  addPerson,
  administerOrg,
  manageTemplates,
  editPerson,
  manageDirectory,
  managePerson,
} from './directory.ts';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing synthetic fixture');
  return value;
}

const lin = required(ORG_A_PEOPLE[0]).id;
const alto = required(ORG_A_PEOPLE[1]).id;
const tenor = required(ORG_A_PEOPLE[2]).id;
const bass = required(ORG_A_PEOPLE[3]).id;
const memberRole = required(
  SYNTHETIC_ROLE_ASSIGNMENTS.find(
    (row) =>
      row.orgId === ORG_A && row.orgPersonId === alto && row.role === 'member',
  ),
);
const registered = (type: string) =>
  required(commands.find((command) => command.type === type));

const affected = (orgPersonId: string) => ({
  'org_person.update': { orgPersonId, patch: { phone: '555-0188' } },
  'org_person.clear_override': { orgPersonId, fields: ['phone'] },
  'section.assign': {
    orgPersonId,
    ensembleId: ORG_A_ENSEMBLES.chorus,
    sectionId: ORG_A_SECTIONS.t1,
    at: '2026-11-01T00:00:00Z',
  },
});

// Each sequence runs against one fresh org. Input IDs remain valid before
// and after preceding operations, including when the whole sequence is denied.
const admin = {
  'mail_allowlist.add_entry': { address: 'op@test.example' },
  'mail_allowlist.remove_entry': { entryId: lin },
  'org.update': { name: 'New name' },
  'org_settings.update': { rsvpVirtualEnabled: true },
  'policy_binding.set': {
    policy: 'directory_listing',
    audience: {
      version: 1,
      root: { kind: 'inGroup', group: ORG_A_GROUPS.board },
    },
  },
  'policy_binding.clear': { policy: 'attendance_tracked' },
  'custom_field.define': {
    entity: 'org_person',
    key: 'notes',
    label: 'Notes',
    type: 'text',
    dataClass: 'personal',
    visibility: 'admins',
    memberEditable: false,
  },
  'custom_field.update': {
    fieldId: ORG_A_CUSTOM_FIELDS.buddy,
    label: 'Partner',
  },
  'custom_field.retire': { fieldId: ORG_A_CUSTOM_FIELDS.joinedOn },
  'ensemble.create': { name: 'New ensemble' },
  'ensemble.update': {
    ensembleId: ORG_A_ENSEMBLES.chamber,
    name: 'New chamber',
  },
  'section.create': {
    ensembleId: ORG_A_ENSEMBLES.chorus,
    name: 'New section',
    color: '#123456',
  },
  'section.update': { sectionId: ORG_A_SECTIONS.upper, name: 'New upper' },
  'season.create': {
    name: 'New season',
    startsOn: '2032-09-01',
    endsOn: '2032-12-31',
  },
  'season.update': {
    seasonId: ORG_A_SEASONS['2026-27'],
    name: 'New season title',
  },
  'role.grant': { orgPersonId: alto, role: 'librarian' },
  'role.revoke': { roleAssignmentId: memberRole.id },
  'org.go_live': { confirmSlug: 'org-a' },
};
const directory = {
  'group.set_expression': {
    groupId: ORG_A_GROUPS.expression,
    expression: { version: 1, root: { kind: 'people', ids: [alto] } },
  },
  'group.create': { name: 'New group' },
  'group.update': { groupId: ORG_A_GROUPS.board, name: 'New board' },
  'group.add_member': { groupId: ORG_A_GROUPS.socialEmails, orgPersonId: lin },
  'group.remove_member': { groupId: ORG_A_GROUPS.board, orgPersonId: lin },
  'position.create': { name: 'New office', maxHolders: 2 },
  'position.update': { positionId: ORG_A_POSITIONS.president, name: 'Chair' },
  'position.add_holder': {
    positionId: ORG_A_POSITIONS.sectionLeader,
    orgPersonId: lin,
  },
  'position.end_holder': {
    positionId: ORG_A_POSITIONS.president,
    orgPersonId: bass,
  },
  'org_person.create': { givenName: 'Synthetic' },
};

test('every product command has its expected capability and target or an explicit account, anonymous or system policy', () => {
  for (const type of Object.keys(admin))
    expect(registered(type), type).toMatchObject({ authorize: administerOrg });
  for (const type of Object.keys(directory))
    expect(registered(type), type).toMatchObject({
      authorize: type === 'org_person.create' ? addPerson : manageDirectory,
    });
  for (const type of Object.keys(affected(tenor)))
    expect(registered(type), type).toMatchObject({
      authorize: type === 'org_person.update' ? editPerson : managePerson,
    });
  for (const [type, [authorize]] of Object.entries(participationCases))
    expect(registered(type), type).toMatchObject({ authorize });
  const importAdmins = [
    'ensure_profile',
    'create_source',
    'update_source',
    'set_source_secret',
    'delete_source',
    'check_source',
    'start_run',
    'record_decisions',
    'reset_decisions',
    'commit_run',
    'cancel_run',
  ].map((name) => 'import.' + name);
  const reportConfiguration = [
    'evaluation.replay_scheduled_run',
    'report_schedule.create',
    'report_schedule.update',
    'report_schedule.delete',
    'pipeline.install_presets',
    'pipeline.set_sections',
  ];
  for (const type of [...importAdmins, ...reportConfiguration])
    expect(registered(type), type).toMatchObject({
      authorize: administerOrg,
      scope: 'org',
      system: [],
    });
  const templates = [
    'reminder_preset.install',
    'reminder_rule.create',
    'reminder_rule.update',
    'reminder_rule.delete',
    'message_template.create',
    'message_template.update',
    'message_template.delete',
    'message_template.test_send',
  ];
  for (const type of templates)
    expect(registered(type), type).toMatchObject({
      authorize: manageTemplates,
      system: [],
    });
  const accountPolicies = [
    'org.create',
    'person.create',
    'person.delete',
    'person.update_profile',
    'org_person.set_sharing',
    'org_person.link',
  ];
  const anonymousPlatform = ['rate_limit.consume'];
  for (const type of anonymousPlatform)
    expect(registered(type), type).toMatchObject({
      scope: 'platform',
      system: [],
    });
  const systemOnly = {
    'import.set_run_status': [
      'job.import.fetch',
      'job.import.map',
      'job.import.commit',
    ],
    'import.record_progress': ['job.import.fetch'],
    'import.mark_fetched': ['job.import.fetch'],
    'import.record_source_check': ['job.import.check_source'],
    'notify.fan_out_ticks': ['job.notify.tick'],
    'reminder_rule.run': ['job.notify.org_tick'],
    'reminder_rule.record_failure': ['job.notify.org_tick'],
    'reminder_rule.skip': ['job.notify.org_tick'],
    'report_schedule.run': ['job.notify.org_tick'],
    'report_schedule.record_failure': ['job.notify.org_tick'],
    'report_schedule.skip': ['job.notify.org_tick'],
    'notification_delivery.send': ['job.notify.deliver_email'],
    'notification_delivery.fail': ['job.notify.deliver_email'],
    'audience.refresh_all': ['job.audience.refresh_all'],
    'audience.refresh_org': ['job.audience.refresh_org'],
    'import.commit_batch': ['import.commit'],
    'import.wipe_for_run': ['job.import.commit'],
    'import.record_mapping': ['job.import.map', 'job.import.commit'],
  };
  for (const [type, purposes] of Object.entries(systemOnly)) {
    const command = registered(type);
    expect(command.system, type).toEqual(purposes);
    if (type.startsWith('import.'))
      expect(command, type).toMatchObject({ authorize: refuseImportActor });
  }
  expect(registered('group.set_expression').system).toEqual([]);
  expect(commands.map((c) => c.type).sort()).toEqual(
    [
      ...Object.keys(admin),
      ...Object.keys(directory),
      ...Object.keys(affected(tenor)),
      ...Object.keys(participationCases),
      ...accountPolicies,
      ...importAdmins,
      ...templates,
      ...reportConfiguration,
      ...anonymousPlatform,
      ...Object.keys(systemOnly),
    ].sort(),
  );
});

dbTest(
  'even a platform operator cannot run system-only audience refreshes',
  async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    for (const type of ['audience.refresh_all', 'audience.refresh_org']) {
      const command = registered(type);
      const ctx = context({
        orgId: command.scope === 'org' ? ORG_A : null,
        actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
      });
      await expect(runCommand(pool, ctx, command, {})).rejects.toBeInstanceOf(
        CommandForbidden,
      );
    }
  },
);

async function seeded(freshDb: FreshDb, linkMember = true) {
  const migrator = await freshDb.migrator();
  await seedTaxonomy(migrator);
  await seedCustomFields(migrator);
  const pool = freshDb.appPool();
  const run = (id: string, type: string, input: unknown) =>
    runCommand(
      pool,
      context({ orgId: ORG_A, actor: { kind: 'person', id } }),
      registered(type),
      input,
    );
  const operator = (type: string, input: unknown) =>
    run(SYNTHETIC_OPERATOR, type, input);
  const member = (type: string, input: unknown) =>
    run(PERSON_UNLINKED, type, input);
  if (linkMember)
    await operator('org_person.link', {
      orgPersonId: bass,
      personId: PERSON_UNLINKED,
      sharedFields: [],
    });
  return { run, operator, member, migrator, pool };
}

for (const role of [
  'operator',
  'org_admin',
  'member',
  'membership_coordinator',
  'unlinked',
] as const) {
  dbTest(
    `administration and directory commands as ${role}`,
    async ({ freshDb }) => {
      const { operator, run, pool } = await seeded(
        freshDb,
        role !== 'unlinked',
      );
      const id =
        role === 'operator'
          ? SYNTHETIC_OPERATOR
          : role === 'org_admin'
            ? PERSON_LINKED
            : PERSON_UNLINKED;
      if (role === 'membership_coordinator')
        await operator('role.grant', { orgPersonId: bass, role });
      for (const [type, input] of Object.entries({
        ...directory,
        ...affected(tenor),
        ...admin,
      })) {
        const result = run(id, type, input);
        if (
          role === 'unlinked' ||
          role === 'member' ||
          (role === 'membership_coordinator' && Object.hasOwn(admin, type))
        ) {
          await expect(result, type).rejects.toBeInstanceOf(CommandForbidden);
        } else if (type === 'mail_allowlist.remove_entry') {
          await expect(result).rejects.toBeInstanceOf(CommandNotFound);
        } else if (type === 'org.go_live') {
          // Keep the production gates intact. The gated error proves the
          // registered command admitted this actor before checking readiness.
          await expect(result).rejects.toMatchObject({ code: 'go_live_gated' });
          await runCommand(
            pool,
            context({ orgId: ORG_A, actor: { kind: 'person', id } }),
            makeGoLiveCommand({ gates: [] }),
            input,
          );
        } else {
          await result;
        }
      }
    },
  );
}

dbTest(
  'only an operator can link an account before the holder confirms sharing',
  async ({ freshDb }) => {
    const { operator, run, member } = await seeded(freshDb);
    expect(registered('org_person.link').system).toEqual(['seed.synthetic']);
    const target = { orgPersonId: alto, personId: SYNTHETIC_OPERATOR };
    for (const scope of [{ scopeGroupId: ORG_A_GROUPS.socialEmails }, {}]) {
      await operator('role.grant', {
        orgPersonId: bass,
        role: 'membership_coordinator',
        ...scope,
      });
      for (const sharedFields of [[], ['name', 'email', 'phone']]) {
        const input = { ...target, sharedFields };
        await expect(
          run(PERSON_LINKED, 'org_person.link', input),
        ).rejects.toBeInstanceOf(CommandForbidden);
        await expect(member('org_person.link', input)).rejects.toBeInstanceOf(
          CommandForbidden,
        );
      }
    }
    await operator('org_person.link', {
      ...target,
      sharedFields: ['name', 'email', 'phone'],
    });
  },
);

dbTest(
  'a scoped coordinator can only write people in the live scope, including on no-ops',
  async ({ freshDb }) => {
    const { member, operator } = await seeded(freshDb);
    await operator('role.grant', {
      orgPersonId: bass,
      role: 'membership_coordinator',
      scopeGroupId: ORG_A_GROUPS.socialEmails,
    });
    for (const [type, input] of Object.entries(affected(tenor))) {
      await expect(member(type, input), type).rejects.toBeInstanceOf(
        CommandForbidden,
      );
    }
    for (const [type, input] of Object.entries(directory)) {
      await expect(member(type, input), type).rejects.toBeInstanceOf(
        CommandForbidden,
      );
    }
    for (const [type, input] of Object.entries(affected(alto)))
      await member(type, input);
    await expect(
      member(
        'org_person.clear_override',
        affected(alto)['org_person.clear_override'],
      ),
    ).resolves.toEqual({ fields: [] });
  },
);

dbTest(
  'all person targets hide missing and foreign IDs even from a member or admin',
  async ({ freshDb }) => {
    const { run } = await seeded(freshDb);
    for (const orgPersonId of [
      required(ORG_B_PEOPLE[0]).id,
      '01920000-0000-7000-8000-000000007f99',
    ]) {
      await expect(
        run(SYNTHETIC_OPERATOR, 'org_person.link', {
          orgPersonId,
          personId: SYNTHETIC_OPERATOR,
          sharedFields: [],
        }),
      ).rejects.toBeInstanceOf(CommandNotFound);
      await expect(
        run(SYNTHETIC_OPERATOR, 'org_person.update', {
          orgPersonId,
          custom: { unregistered: null },
        }),
      ).rejects.toBeInstanceOf(CommandNotFound);
      for (const [type, input] of Object.entries(affected(orgPersonId))) {
        for (const id of [PERSON_UNLINKED, PERSON_LINKED, SYNTHETIC_OPERATOR]) {
          await expect(run(id, type, input), type).rejects.toBeInstanceOf(
            CommandNotFound,
          );
        }
      }
    }
  },
);

dbTest(
  'sensitive custom writes, null removals and mixed patches require admin and people sensitive access',
  async ({ freshDb }) => {
    const { member, operator, run, migrator } = await seeded(freshDb);
    await operator('role.grant', {
      orgPersonId: bass,
      role: 'membership_coordinator',
    });
    const secret = canary('custom');
    const db = drizzle({ client: migrator });
    const snapshot = () =>
      asTenant(migrator, ORG_A, async () => ({
        people: await db
          .select()
          .from(schema.orgPerson)
          .where(eq(schema.orgPerson.orgId, ORG_A))
          .orderBy(schema.orgPerson.id),
        audit: await db.$count(
          schema.auditLog,
          eq(schema.auditLog.orgId, ORG_A),
        ),
        events: await db.$count(
          schema.domainEvent,
          eq(schema.domainEvent.orgId, ORG_A),
        ),
      }));
    const before = await snapshot();
    for (const value of [secret, null]) {
      const custom = { voice_range: 'high', emergency_contact: value };
      for (const operation of [
        () =>
          member('org_person.update', {
            orgPersonId: alto,
            patch: { givenName: 'Changed' },
            custom,
          }),
        () => member('org_person.create', { givenName: 'Synthetic', custom }),
      ]) {
        const error: unknown = await operation().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(CommandForbidden);
        expectNoCanaries(error, [secret]);
      }
    }
    expect(await snapshot()).toEqual(before);
    const update = (custom: Record<string, unknown>) =>
      member('org_person.update', { orgPersonId: alto, custom });
    await expect(update({ voice_range: 'high' })).resolves.toEqual({
      changed: ['custom'],
    });
    await expect(update({ voice_range: 'high' })).resolves.toEqual({
      changed: [],
    });
    await expect(update({ unregistered: secret })).rejects.toMatchObject({
      code: 'invalid_custom_field',
      problemDetails: { reason: 'unknown_key' },
    });
    await expect(
      update({ voice_range: secret, zzz: null }),
    ).rejects.toMatchObject({
      code: 'invalid_custom_field',
      problemDetails: { key: 'voice_range', reason: 'unknown_option' },
    });
    await expect(update({ voice_range: secret })).rejects.toMatchObject({
      code: 'invalid_custom_field',
      problemDetails: { reason: 'unknown_option' },
    });
    await run(PERSON_LINKED, 'org_person.create', {
      givenName: 'Synthetic',
      custom: { emergency_contact: secret },
    });
    await run(PERSON_LINKED, 'org_person.update', {
      orgPersonId: alto,
      custom: { emergency_contact: null },
    });
    await operator('org_person.update', {
      orgPersonId: alto,
      custom: { emergency_contact: secret },
    });
  },
);
dbTest(
  'an admin cannot override global or self-service rules, and a member cannot supply a system actor',
  async ({ freshDb }) => {
    const { pool, run, member } = await seeded(freshDb);
    const platform = context({
      orgId: null,
      actor: { kind: 'person', id: PERSON_LINKED },
    });
    for (const [type, input] of Object.entries({
      'org.create': {
        slug: 'synthetic-new',
        name: 'New org',
        timeZone: 'UTC',
        locale: 'en-US',
      },
      'person.create': { givenName: 'Synthetic' },
      'person.update_profile': {
        personId: PERSON_UNLINKED,
        patch: { givenName: 'Changed' },
      },
      'person.delete': { personId: PERSON_UNLINKED },
    })) {
      await expect(
        runCommand(pool, platform, registered(type), input),
        type,
      ).rejects.toBeInstanceOf(CommandForbidden);
    }
    await expect(
      run(PERSON_LINKED, 'org_person.set_sharing', {
        orgPersonId: bass,
        sharedFields: ['name'],
      }),
    ).rejects.toBeInstanceOf(CommandForbidden);
    await expect(
      member('org_person.create', {
        givenName: 'Synthetic',
        actor: { kind: 'system', purpose: 'import.commit' },
      }),
    ).rejects.toBeInstanceOf(CommandForbidden);
  },
);
