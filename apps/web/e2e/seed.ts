import { FixedClock, timeContext } from '@tactus/clock';
import {
  addMailAllowlistEntryCommand,
  approveLeaveCommand,
  configureAttendancePolicyCommand,
  createEventCommand,
  createMessageTemplateCommand,
  createReminderRuleCommand,
  grantRoleCommand,
  recordAttendanceCommand,
  recordRsvpCommand,
  requestLeaveCommand,
  runCommand,
  setRosterEventOverrideCommand,
  updateEventCommand,
  updateSeasonCommand,
} from '@tactus/commands';
import { generateOrg, seedSyntheticOrgs } from '@tactus/synthetic';
import { Client, Pool } from 'pg';
import {
  ATTENDANCE_POLICY_PRESETS,
  DEFAULT_POLICY_BINDINGS,
  POLICY_KINDS,
} from '@tactus/domain';
import {
  ORG_A,
  ORG_B,
  ORG_A_ATTENDANCE_VALUES,
  POLICY_ENSEMBLE,
  POLICY_EVENTS,
  POLICY_PEOPLE,
  seedDebriefCanaries,
  SYNTHETIC_NOW,
  SYNTHETIC_ORGS,
  SYNTHETIC_ORG_SETTINGS,
} from '@tactus/test-db/fixtures';
import { withTestMigrator } from '@tactus/test-db/stack';

export const OPERATOR = 'operator@example.test';
export const MEMBER = 'member@synthetic-alpha.example.test';
export const NOBODY = 'nobody@example.test';
export const LIVE_ADMIN = 'live-admin@example.test';
const liveOrg = '01920000-0000-7000-8000-000000000146';

const operator = {
  id: '01920000-0000-7000-8000-000000000143',
  givenName: 'Synthetic',
  familyName: 'Operator',
  loginEmail: OPERATOR,
  hideDeclinedEvents: false,
};
const member = {
  ...operator,
  id: '01920000-0000-7000-8000-000000000144',
  familyName: 'Member',
  loginEmail: MEMBER,
  locale: 'en-GB',
};
const nobody = {
  ...operator,
  id: '01920000-0000-7000-8000-000000000145',
  familyName: 'Unlinked',
  loginEmail: NOBODY,
};
const liveAdmin = {
  ...operator,
  id: '01920000-0000-7000-8000-000000000147',
  loginEmail: LIVE_ADMIN,
};

export async function seed(migratorUrl: string, appUrl: string) {
  await withTestMigrator(migratorUrl, async (db, { person, org }) => {
    await db.insert(person).values([operator, member, nobody, liveAdmin]);
    const live = {
      id: liveOrg,
      slug: 'synthetic-live',
      name: 'Synthetic Live',
      homeRegion: 'us',
      timeZone: 'America/New_York',
      locale: 'en-US',
      status: 'evaluation',
    } as const;
    // As in test-db's live fixture, new organizations always start in evaluation.
    await db.insert(org).values(live);
    await db
      .insert(org)
      .values(live)
      .onConflictDoUpdate({
        target: org.id,
        set: { status: 'live', wentLiveAt: SYNTHETIC_NOW },
      });
    await db.insert(org).values(
      SYNTHETIC_ORGS.map((row) => ({
        ...row,
        slug: row.id === ORG_A ? 'synthetic-alpha' : 'synthetic-beta',
        name: row.id === ORG_A ? 'Synthetic Alpha' : 'Synthetic Beta',
      })),
    );
  });
  for (const [orgId, people] of [
    [ORG_A, [operator, member]],
    [ORG_B, [operator]],
    [liveOrg, [liveAdmin]],
  ] as const) {
    await withTestMigrator(
      migratorUrl,
      async (db, tables) => {
        await db
          .insert(tables.orgSettings)
          .values(
            SYNTHETIC_ORG_SETTINGS.filter(
              (row) => row.orgId === (orgId === liveOrg ? ORG_A : orgId),
            ).map((row) => ({ ...row, id: orgId, orgId })),
          );
        await db.insert(tables.policyBinding).values(
          POLICY_KINDS.map((policy, index) => ({
            orgId,
            policy,
            audience: DEFAULT_POLICY_BINDINGS[policy],
            id: `01920000-0000-7000-8000-00000000072${String(index)}`,
          })),
        );
        for (const person of people) {
          await db.insert(tables.orgPerson).values({
            orgId,
            id: person.id,
            personId: person.id,
            givenName: person.givenName,
            familyName: person.familyName,
            sharedFields: ['name'],
            overriddenFields: [],
            custom: {},
          });
          await db.insert(tables.roleAssignment).values({
            orgId,
            id: person.id,
            orgPersonId: person.id,
            role: person === member ? 'member' : 'org_admin',
            validDuring: { from: SYNTHETIC_NOW, to: null },
          });
        }
      },
      orgId,
    );
  }
  await seedReports(migratorUrl, appUrl);
  await seedChorale(migratorUrl, appUrl);
}

async function seedFullAllowlist(pool: Pool) {
  const ctx = {
    ...timeContext(new FixedClock(SYNTHETIC_NOW), null),
    orgId: liveOrg,
    actor: { kind: 'person', id: liveAdmin.id },
    requestId: '01920000-0000-7000-8000-000000000148',
    source: 'admin',
  } as const;
  for (let i = 0; i < 50; i++) {
    await runCommand(pool, ctx, addMailAllowlistEntryCommand, {
      address: 'op' + String(i) + '@test.example',
    });
  }
}

export const reportCanaries = [
  'PRIVATE_RSVP',
  'PRIVATE_MARK',
  'PRIVATE_REASON',
  'PRIVATE_AUDITION',
] as const;

// Exercise the same production-event, roster, leave and audition scenarios
// as the in-process API tests. Keep the existing accounts and org slugs.
async function seedReports(migratorUrl: string, appUrl: string) {
  const client = new Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    await seedDebriefCanaries(client, reportCanaries);
  } finally {
    await client.end();
  }
  const pool = new Pool({ connectionString: appUrl });
  try {
    const context = {
      ...timeContext(new FixedClock(SYNTHETIC_NOW), null),
      orgId: ORG_A,
      actor: { kind: 'person', id: operator.id },
      requestId: '01920000-0000-7000-8000-000000001370',
      source: 'admin',
    } as const;
    // The second rehearsal has a flagged value, two types of absence,
    // a missing mark, a reached step, and a mark outside the roster.
    for (const [orgPersonId, attendanceValueDefId] of [
      [POLICY_PEOPLE.soprano1, ORG_A_ATTENDANCE_VALUES.late],
      [POLICY_PEOPLE.soprano3, ORG_A_ATTENDANCE_VALUES.absent],
    ] as const) {
      await runCommand(pool, context, recordAttendanceCommand, {
        orgPersonId,
        attendanceValueDefId,
        eventId: POLICY_EVENTS.marked.r2,
        source: 'admin',
      });
    }
    await runCommand(pool, context, configureAttendancePolicyCommand, {
      ...ATTENDANCE_POLICY_PRESETS.cantori,
      ensembleId: POLICY_ENSEMBLE,
    });
    // Already recorded at the historical snapshot, with a different future scope.
    await runCommand(pool, context, configureAttendancePolicyCommand, {
      ...ATTENDANCE_POLICY_PRESETS.cantori,
      ensembleId: POLICY_ENSEMBLE,
      name: 'Synthetic season policy',
      scope: 'season',
      effectiveAt: '2032-01-01T00:00:00Z',
    });
  } finally {
    await pool.end();
  }
}

function choralePlan() {
  const plan = generateOrg({
    seed: 'chorale',
    slug: 'synthetic-chorale',
    name: 'Synthetic Chorale',
  });
  const { rows, handles } = plan;
  const member = rows.orgPerson.find((p) => p.id === handles.member);
  const global = rows.person.find((p) => p.id === member?.personId);
  const previous = rows.sectionAssignment.find(
    (a) => a.orgPersonId === handles.alum,
  );
  const alto = rows.section.find((s) => s.abbreviation === 'A1');
  if (!member || !global || !previous || !alto)
    throw new Error('Missing Chorale fixtures');
  // Supply a change of part, accented name and optional fields absent from tiny.
  rows.sectionAssignment.push({
    ...previous,
    id: '01920000-0000-7000-8000-000000000731',
    orgPersonId: member.id,
    sectionId: alto.id,
  });
  for (const row of [member, global]) {
    row.familyName = 'Cónley';
    row.pronouns = 'she/her';
    row.bio = 'I sing with the chamber choir and help welcome new singers.';
    row.address = {
      lines: ['73 Example Lane'],
      locality: 'Sampletown',
      region: 'NY',
      postalCode: '10001',
      country: 'US',
    };
  }
  return plan;
}

async function seedChorale(migratorUrl: string, appUrl: string) {
  const pool = new Pool({ connectionString: appUrl });
  try {
    await seedFullAllowlist(pool);
    const [org] = await seedSyntheticOrgs(pool, [choralePlan()]);
    if (!org) throw new Error('Missing Chorale');
    const admin = org.rows.orgPerson.find(
      (p) => p.id === org.handles.admin,
    )?.personId;
    const member = org.rows.orgPerson.find((p) => p.id === org.handles.member);
    const account = org.rows.person.find((p) => p.id === member?.personId);
    if (!admin || !member || !account?.email)
      throw new Error('Missing Chorale accounts');
    const loginEmail = account.email;
    await withTestMigrator(migratorUrl, async (db, { person }) => {
      await db
        .insert(person)
        .values(account)
        .onConflictDoUpdate({
          target: person.id,
          set: { loginEmail, emailVerified: true },
        });
    });
    await withTestMigrator(
      migratorUrl,
      async (db, { orgPerson, capturedMail }) => {
        // Exercise the real gate capture with hostile MIME parts that the
        // product's own template renderer does not generate.
        const [captured] = org.rows.capturedMail;
        if (!captured) throw new Error('Missing synthetic capture');
        await db
          .insert(capturedMail)
          .values(captured)
          .onConflictDoUpdate({
            target: [capturedMail.orgId, capturedMail.id],
            set: {
              replyTo: ['director@cantori.example'],
              headers: { 'Auto-Submitted': 'auto-generated' },
              textBody: 'See https://cantori.example/rehearsal for details.',
              htmlBody:
                '<img src=https://tracker.example/p.gif><script>window.tracked=true</script>',
            },
          });
        await db.insert(orgPerson).values({
          orgId: org.orgId,
          id: operator.id,
          personId: operator.id,
          email: 'op@test.example',
          givenName: operator.givenName,
          familyName: operator.familyName,
          sharedFields: ['name'],
          overriddenFields: [],
          custom: {},
        });
      },
      org.orgId,
    );
    const context = {
      ...timeContext(new FixedClock(SYNTHETIC_NOW), null),
      orgId: org.orgId,
      actor: { kind: 'person', id: admin },
      requestId: '01920000-0000-7000-8000-000000000732',
      source: 'admin',
    } as const;
    await runCommand(pool, context, grantRoleCommand, {
      orgPersonId: operator.id,
      role: 'org_admin',
    });
    // The member is on approved leave for the overnight rehearsal below.
    // The operator and admin still receive two captures for pagination.
    const audience = {
      version: 1,
      root: {
        kind: 'people',
        ids: [member.id, operator.id, org.handles.admin],
      },
    };
    const [template] = org.rows.messageTemplate;
    if (!template) throw new Error('Missing reminder template');
    await runCommand(pool, context, createReminderRuleCommand, {
      name: 'Rehearsal reminder',
      audience,
      templateId: template.id,
      trigger: {
        kind: 'event_relative',
        offsetMinutes: -60,
        eventTypeIds: null,
      },
    });
    for (const trigger of [
      {
        kind: 'production_start_relative',
        offsetMinutes: -60,
        ensembleId: null,
      },
      {
        kind: 'recurring',
        cadence: { weekdays: [2], time: '18:30' },
        contextProduction: null,
      },
    ]) {
      const name =
        trigger.kind === 'recurring' ? 'Weekly update' : 'Production kickoff';
      const { templateId } = await runCommand(
        pool,
        context,
        createMessageTemplateCommand,
        {
          name,
          kind: trigger.kind,
          subject: name,
          body: 'Hello {{ recipient.first_name }}',
        },
      );
      await runCommand(pool, context, createReminderRuleCommand, {
        name,
        templateId,
        trigger,
        audience,
        active: false,
      });
    }

    await runCommand(pool, context, grantRoleCommand, {
      orgPersonId: org.handles.member,
      role: 'production_manager',
      productionId: org.handles.currentProduction,
    });

    // Tiny has adjacent seasons and its guaranteed cancellation can belong to the previous season.
    const previous = org.rows.production.find(
      (p) => p.id === org.handles.pastProduction,
    );
    const rehearsal = org.rows.event.find(
      (e) => e.id === org.handles.nextRehearsal,
    );
    const standalone = org.rows.event.find((e) => !e.productionId);
    if (!previous || !rehearsal || !standalone)
      throw new Error('Missing schedule fixtures');
    await runCommand(pool, context, updateSeasonCommand, {
      seasonId: previous.seasonId,
      endsOn: '2026-07-31',
    });
    const common = {
      productionId: org.handles.currentProduction,
      eventTypeId: rehearsal.eventTypeId,
      location: 'Synthetic Hall',
    };
    await runCommand(pool, context, createEventCommand, {
      ...common,
      title: 'Open rehearsal',
      status: 'cancelled',
      timing: {
        allDay: false,
        startsAt: '2026-10-01T23:00:00Z',
        endsAt: '2026-10-02T01:00:00Z',
      },
    });
    // Two occurrences of 1:30 AM in New York, an hour apart.
    const { eventId } = await runCommand(pool, context, createEventCommand, {
      ...common,
      title: 'Overnight rehearsal',
      status: 'tentative',
      timing: {
        allDay: false,
        startsAt: '2026-11-01T05:30:00Z',
        endsAt: '2026-11-01T07:30:00Z',
      },
    });
    await runCommand(pool, context, updateEventCommand, {
      eventId,
      timing: {
        allDay: false,
        startsAt: '2026-11-01T05:30:00Z',
        endsAt: '2026-11-01T06:30:00Z',
        callAt: '2026-11-01T05:00:00Z',
      },
    });
    // A known pair of answers and marks on the extra rehearsal, plus
    // per-event casting on the upcoming date. Tiny itself varies by seed.
    const singer = org.rows.orgPerson.find((p) => p.familyName === 'Dejesus');
    const present = org.rows.attendanceValueDef.find(
      (v) => v.name === 'Present',
    );
    if (!singer || !present) throw new Error('Missing attendance fixtures');
    await runCommand(pool, context, setRosterEventOverrideCommand, {
      orgPersonId: org.handles.member,
      eventId: rehearsal.id,
      category: 'off_roster',
    });
    await runCommand(pool, context, recordRsvpCommand, {
      orgPersonId: singer.id,
      eventId,
      value: 'yes',
      source: 'admin',
    });
    await runCommand(pool, context, recordRsvpCommand, {
      orgPersonId: org.handles.member,
      eventId,
      value: 'no',
      source: 'admin',
    });
    const { leaveId } = await runCommand(pool, context, requestLeaveCommand, {
      orgPersonId: org.handles.member,
      startsOn: '2026-11-01',
      endsOn: '2026-11-01',
    });
    await runCommand(pool, context, approveLeaveCommand, { leaveId });
    await runCommand(
      pool,
      {
        ...context,
        ...timeContext(new FixedClock(SYNTHETIC_NOW.add({ hours: 24 })), null),
      },
      recordAttendanceCommand,
      {
        orgPersonId: singer.id,
        eventId,
        attendanceValueDefId: present.id,
        source: 'admin',
      },
    );
    await runCommand(pool, context, createEventCommand, {
      eventTypeId: standalone.eventTypeId,
      title: 'Choir weekend',
      timing: { allDay: true, startDate: '2026-11-07', endDate: '2026-11-08' },
    });
  } finally {
    await pool.end();
  }
}

export async function restrictLogin(
  migratorUrl: string,
  org: 'alpha' | 'beta',
  role: 'org_admin' | 'member' | null,
) {
  const orgId = org === 'alpha' ? ORG_A : ORG_B;
  await withTestMigrator(
    migratorUrl,
    async (db, { policyBinding }) => {
      const audience = role
        ? ({
            version: 1,
            root: { kind: 'hasRole', role },
          } as const)
        : DEFAULT_POLICY_BINDINGS.login_access;
      await db
        .insert(policyBinding)
        .values({
          orgId,
          id: '01920000-0000-7000-8000-000000000729',
          policy: 'login_access',
          audience,
        })
        .onConflictDoUpdate({
          target: [policyBinding.orgId, policyBinding.policy],
          set: { audience },
        });
    },
    orgId,
  );
}
