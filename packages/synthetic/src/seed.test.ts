import { isAudienceMember } from '@tactus/audience';
import { FixedClock, Temporal } from '@tactus/clock';
import * as commandsModule from '@tactus/commands';
import {
  CommandForbidden,
  commands,
  runCommand,
  type CommandContext,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import {
  checkAuditCoverage,
  checkRlsCoverage,
  schema,
  sensitiveColumns,
  setSessionContext,
} from '@tactus/db';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, vi } from 'vitest';
import {
  generateOrg,
  PRESETS,
  SEED_STEPS,
  seedOrgCommand,
  seedSyntheticOrgs,
  SYNTHETIC_ANCHOR,
  SYNTHETIC_SENSITIVE_PREFIX,
  validateSyntheticOrg,
  type SeededOrg,
  type SeedStep,
  type SyntheticOrg,
} from './index.ts';
import { at, byId, canonical } from './testing/helpers.ts';
import { expectedCells, onLeave, tracked } from './testing/participation.ts';
import { SYNTHETIC_TABLE_KEYS } from './types.ts';

const transitions = vi.hoisted(() => [] as { now: string; clock: string }[]);
vi.mock('@tactus/commands', async (importOriginal) => {
  const actual = await importOriginal<typeof commandsModule>();
  return {
    ...actual,
    transitionProduction: (
      ...args: Parameters<typeof actual.transitionProduction>
    ) => {
      transitions.push({
        now: String(args[1].now),
        clock: String(args[1].clock.now()),
      });
      return actual.transitionProduction(...args);
    },
  };
});

const context = (overrides: Partial<CommandContext> = {}): CommandContext => ({
  clock: new FixedClock(SYNTHETIC_ANCHOR),
  timeTravel: null,
  requestId: '01920000-0000-7000-8000-0000000000f1',
  actor: systemActor('seed.synthetic'),
  orgId: null,
  source: 'system',
  ...overrides,
});

async function asOrg<T>(
  pool: Pool,
  orgId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await setSessionContext(client, {
      orgId,
      actor: systemActor('seed.synthetic'),
      requestId: '01920000-0000-7000-8000-0000000000f1',
      now: SYNTHETIC_ANCHOR,
    });
    return await fn(client);
  } finally {
    await client.query('rollback');
    client.release();
  }
}

/** The plan row with every plan ID replaced by the seeded one. */
function translate(row: unknown, ids: ReadonlyMap<string, string>): string {
  return canonical(row).replaceAll(UUID, (id) => ids.get(id) ?? id);
}
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** The `<person> <event>` pairs, in plan IDs, that an approved leave of the plan covers. */
function planCovered(plan: SyntheticOrg): string[] {
  return expectedCells(plan)
    .filter((c) => tracked(plan, c.event) && onLeave(plan, c))
    .map((c) => `${c.orgPersonId} ${c.event.id}`);
}

/** The one kind of row the plan doesn't have: leave marks, on exactly the covered events. */
function expectLeaveMarks(plan: SyntheticOrg, seeded: SeededOrg) {
  const actual = (id: string) => seeded.planToActual.get(id) ?? id;
  const marks = seeded.rows.attendance.filter((a) => a.source === 'leave');
  expect(marks.map((a) => `${a.orgPersonId} ${a.eventId}`).sort()).toEqual(
    planCovered(plan)
      .map((pair) => pair.split(' ').map(actual).join(' '))
      .sort(),
  );
  expect(seeded.rows.attendance).toHaveLength(
    plan.rows.attendance.length + marks.length,
  );
  const value = plan.rows.attendanceValueDef.find((d) => d.name === 'Leave');
  const leaves = byIdMap(seeded.rows.leave);
  for (const mark of marks) {
    const leave = leaves.get(mark.leaveId ?? '');
    expect([
      mark.attendanceValueDefId,
      mark.attendanceNote,
      leave?.orgPersonId,
      leave?.status,
      String(mark.recordedAt),
    ]).toEqual([
      actual(value?.id ?? ''),
      null,
      mark.orgPersonId,
      'approved',
      String(leave?.approvedAt),
    ]);
  }
}
const byIdMap = <T extends { id: string }>(rows: readonly T[]) =>
  new Map(rows.map((r) => [r.id, r]));

function expectMatches(plan: SyntheticOrg, seeded: SeededOrg) {
  for (const key of SYNTHETIC_TABLE_KEYS) {
    const actual = new Map(
      seeded.rows[key].map((row) => [row.id, canonical(row)]),
    );
    for (const row of plan.rows[key]) {
      const id = seeded.planToActual.get(row.id);
      expect(id, key).toBeDefined();
      expect(actual.get(id ?? ''), key).toBe(
        translate(row, seeded.planToActual),
      );
    }
    if (!['orgSettings', 'policyBinding', 'attendance'].includes(key))
      expect(seeded.rows[key], key).toHaveLength(plan.rows[key].length);
  }
  expect(seeded.rows.orgSettings).toEqual([
    expect.objectContaining({
      orgId: seeded.orgId,
      rsvpPartialEnabled: true,
      absenceRounding: 'floor',
      leaveAttendanceValueId: seeded.rows.attendanceValueDef.find(
        (d) => d.name === 'Leave',
      )?.id,
    }),
  ]);
  expectLeaveMarks(plan, seeded);
  expect(seeded.rows.policyBinding.map((b) => b.policy).sort()).toEqual([
    'attendance_tracked',
    'directory_listing',
    'login_access',
  ]);
  for (const [name, planId] of Object.entries<string>({ ...plan.handles }))
    expect(seeded.handles[name as keyof SeededOrg['handles']]).toBe(
      seeded.planToActual.get(planId),
    );
}

async function counts(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  const { rows } = await migrator.query<{ n: number }>(
    'select (select count(*) from org)::int + (select count(*) from person)::int as n',
  );
  return rows[0]?.n;
}

describe('seeding', () => {
  dbTest(
    'seeds ORG_A and ORG_B through the command layer',
    async ({ freshDb }) => {
      const pool = freshDb.appPool();
      const planA = generateOrg({ seed: 'a', orgId: ORG_A });
      const planB = generateOrg({ seed: 'b', orgId: ORG_B });
      transitions.length = 0;
      const [a, b] = await seedSyntheticOrgs(pool, [planA, planB]);
      if (!a || !b) throw new Error('two orgs');
      expect([a.orgId, b.orgId]).toEqual([ORG_A, ORG_B]);
      expect(String(a.anchor)).toBe('2027-01-20T00:00:00Z');
      expectMatches(planA, a);
      expectMatches(planB, b);
      expect(validateSyntheticOrg(a)).toEqual([]);
      expect(validateSyntheticOrg(b)).toEqual([]);
      expect(at(a.rows.org).status).toBe('evaluation');

      // Production transitions get a derived context at a notional instant.
      const done = [...planA.rows.production, ...planB.rows.production].filter(
        (p) => p.state === 'completed' || p.state === 'cancelled',
      );
      expect(transitions).toHaveLength(done.length);
      for (const t of transitions) {
        expect(t.clock).toBe(t.now);
        expect(Temporal.Instant.compare(t.now, SYNTHETIC_ANCHOR)).toBeLessThan(
          0,
        );
      }

      const migrator = await freshDb.migrator();
      const links = await migrator.query<{ n: number }>(
        'select count(*)::int as n from person_org_link where linked_org_id = $1',
        [ORG_A],
      );
      expect(links.rows[0]?.n).toBe(
        a.rows.orgPerson.filter((p) => p.personId !== null).length,
      );

      await asOrg(pool, ORG_A, async (client) => {
        const db = drizzle({ client, schema });
        // None of org B's rows are visible.
        for (const table of [
          schema.orgPerson,
          schema.production,
          schema.event,
          schema.domainEvent,
          schema.auditLog,
        ]) {
          const rows = await db.select({ orgId: table.orgId }).from(table);
          expect(new Set(rows.map((r) => r.orgId))).toEqual(new Set([ORG_A]));
        }

        const events = await db.select().from(schema.domainEvent);
        expect(new Set(events.map((e) => String(e.xactId))).size).toBe(1);
        for (const e of events) {
          expect([
            e.source,
            e.actorKind,
            e.actorPurpose,
            String(e.occurredAt),
          ]).toEqual([
            'system',
            'system',
            'seed.synthetic',
            '2027-01-20T00:00:00Z',
          ]);
        }
        const emitted = (type: string) =>
          events.filter((e) => e.type === type).length;
        expect(emitted('production.created')).toBe(a.rows.production.length);
        expect(emitted('event.created')).toBe(a.rows.event.length);
        expect(emitted('production.state_changed')).toBeGreaterThan(0);
        expect(emitted('org.created')).toBe(1);
        expect(emitted('org.went_live')).toBe(0);

        const audit = await db.select().from(schema.auditLog);
        const inserted = new Set(
          audit
            .filter(
              (r) =>
                r.op === 'insert' &&
                r.actorKind === 'system' &&
                r.actorPurpose === 'seed.synthetic' &&
                String(r.recordedAt) === '2027-01-20T00:00:00Z',
            )
            .map((r) => `${r.tableName} ${r.rowId}`),
        );
        for (const r of audit)
          expect(String(r.recordedAt)).toBe('2027-01-20T00:00:00Z');
        const tenant = {
          org_settings: a.rows.orgSettings,
          org_person: a.rows.orgPerson,
          ensemble: a.rows.ensemble,
          section: a.rows.section,
          section_assignment: a.rows.sectionAssignment,
          season: a.rows.season,
          event_type: a.rows.eventType,
          production: a.rows.production,
          event: a.rows.event,
          role_assignment: a.rows.roleAssignment,
          policy_binding: a.rows.policyBinding,
          roster_state_def: a.rows.rosterStateDef,
          roster_entry: a.rows.rosterEntry,
          roster_event_override: a.rows.rosterEventOverride,
          production_section_override: a.rows.productionSectionOverride,
          attendance_value_def: a.rows.attendanceValueDef,
          rsvp: a.rows.rsvp,
          attendance: a.rows.attendance,
          leave: a.rows.leave,
          person_group: a.rows.personGroup,
          group_membership: a.rows.groupMembership,
          position: a.rows.position,
          position_holder: a.rows.positionHolder,
          audition_stage_def: a.rows.auditionStageDef,
          audition: a.rows.audition,
        };
        for (const rows of Object.values(tenant))
          expect(rows.length).toBeGreaterThan(0);

        // The command layer wrote every participation fact.
        expect(emitted('rsvp.changed')).toBe(a.rows.rsvp.length);
        const recorded = events.filter((e) => e.type === 'attendance.recorded');
        expect(
          recorded.filter(
            (e) => (e.payload as { source: string }).source !== 'leave',
          ),
        ).toHaveLength(
          a.rows.attendance.filter((x) => x.source !== 'leave').length,
        );
        expect(a.rows.attendance.some((x) => x.source === 'leave')).toBe(true);

        // K8: approval is recorded when it happened, while the audit rows carry the anchor.
        const approved = planA.rows.leave.filter(
          (l) => l.status === 'approved',
        );
        expect(approved.length).toBeGreaterThan(0);
        for (const planned of approved) {
          const id = a.planToActual.get(planned.id);
          const stored = await db
            .select()
            .from(schema.leave)
            .where(eq(schema.leave.id, id ?? ''));
          expect(String(stored[0]?.approvedAt)).toBe(
            String(planned.approvedAt),
          );
          expect(String(planned.approvedAt)).not.toBe(String(SYNTHETIC_ANCHOR));
          const rows = audit.filter((r) => r.rowId === id);
          expect(rows.length).toBeGreaterThan(0);
          for (const r of rows)
            expect(String(r.recordedAt)).toBe('2027-01-20T00:00:00Z');
        }

        // The cancelled event keeps its RSVPs and has no attendance.
        const on = (eventId: string) => [
          a.rows.rsvp.filter((r) => r.eventId === eventId).length > 0,
          a.rows.attendance.filter((r) => r.eventId === eventId).length,
        ];
        expect(on(a.handles.cancelledEvent)).toEqual([true, 0]);
        for (const [table, rows] of Object.entries(tenant))
          for (const row of rows)
            expect(inserted).toContain(`${table} ${row.id}`);

        // admin and member match login_access at the anchor; alum and unlinked don't.
        const binding = a.rows.policyBinding.find(
          (x) => x.policy === 'login_access',
        );
        if (!binding) throw new Error('no login_access');
        expect(binding.audience).toEqual({
          version: 1,
          root: {
            kind: 'or',
            of: [
              { kind: 'hasRole', role: 'member' },
              { kind: 'hasRole', role: 'org_admin' },
            ],
          },
        });
        const matches = (orgPersonId: string) =>
          isAudienceMember(client, binding.audience, {
            orgId: ORG_A,
            orgPersonId,
            now: SYNTHETIC_ANCHOR,
          });
        expect(await matches(a.handles.admin)).toBe(true);
        expect(await matches(a.handles.member)).toBe(true);
        expect(await matches(a.handles.alum)).toBe(false);
        expect(await matches(a.handles.unlinked)).toBe(false);
        expect(await matches(a.handles.sectionLeader)).toBe(true);
        expect(await matches(a.handles.applicant)).toBe(false);
      });

      expect(await checkRlsCoverage(migrator)).toEqual([]);
      expect(await checkAuditCoverage(migrator)).toEqual([]);
    },
  );

  dbTest('a live plan goes live at the anchor, once', async ({ freshDb }) => {
    const pool = freshDb.appPool();
    const plan = generateOrg({ seed: 'live', status: 'live' });
    const [org] = await seedSyntheticOrgs(pool, [plan]);
    if (!org) throw new Error('one org');
    expect(at(org.rows.org).status).toBe('live');
    expect(String(at(org.rows.org).wentLiveAt)).toBe('2027-01-20T00:00:00Z');
    expectMatches(plan, org);
    await asOrg(pool, org.orgId, async (client) => {
      const events = await drizzle({ client, schema })
        .select()
        .from(schema.domainEvent);
      expect(events.filter((e) => e.type === 'org.went_live')).toHaveLength(1);
    });
  });

  dbTest(
    'refuses other actors, invalid plans, and existing orgs, writing nothing',
    async ({ freshDb }) => {
      const pool = freshDb.appPool();
      const plan = generateOrg({ seed: 'refused', orgId: ORG_A });
      const person = {
        kind: 'person',
        id: '01920000-0000-7000-8000-0000000000e1',
      } as const;
      for (const actor of [person, systemActor('import.commit')]) {
        await expect(
          runCommand(pool, context({ actor }), seedOrgCommand, plan),
        ).rejects.toThrow(CommandForbidden);
      }
      // The handler's authorize refuses whoever reaches it.
      await expect(
        seedOrgCommand.authorize(
          undefined as never,
          { actor: person } as never,
          plan,
        ),
      ).rejects.toThrow(CommandForbidden);
      expect(await counts(freshDb)).toBe(0);

      const invalid = generateOrg({ seed: 'refused', orgId: ORG_A });
      const secret = canary('email');
      at(invalid.rows.person).email = `${secret}@real.org`;
      at(invalid.rows.orgPerson).custom = { note: secret };
      const error: unknown = await runCommand(
        pool,
        context(),
        seedOrgCommand,
        invalid,
      ).catch((e: unknown) => e);
      expect(error).toMatchObject({
        name: 'CommandRejected',
        code: 'invalid_plan',
        status: 422,
      });
      const json = JSON.stringify(error);
      expect(json).not.toContain(secret);
      expect(json).not.toContain(SYNTHETIC_SENSITIVE_PREFIX);
      expect(await counts(freshDb)).toBe(0);

      await seedSyntheticOrgs(pool, [plan]);
      const seeded = await counts(freshDb);
      const sameId = generateOrg({ seed: 'other', orgId: ORG_A });
      const sameSlug = generateOrg({
        seed: 'other',
        slug: at(plan.rows.org).slug,
      });
      for (const again of [plan, sameId, sameSlug]) {
        await expect(
          runCommand(pool, context(), seedOrgCommand, again),
        ).rejects.toMatchObject({
          code: 'org_exists',
          status: 409,
        });
      }
      expect(await counts(freshDb)).toBe(seeded);
    },
  );

  dbTest('is outside the product registry', () => {
    expect(seedOrgCommand.type).toBe('synthetic.seed_org');
    expect(seedOrgCommand.scope).toBe('platform');
    expect(commands.map((c) => c.type)).not.toContain('synthetic.seed_org');
  });

  dbTest(
    'runs an added step between schedule and cancellations, in the tenant',
    async ({ freshDb }) => {
      const pool = freshDb.appPool();
      const plan = generateOrg({ seed: 'step' });
      const seen: unknown[] = [];
      const steps = SEED_STEPS as SeedStep[];
      steps.push({
        name: 'probe',
        order: 115,
        run: async (tx, ctx, p, ids) => {
          const rows = await tx
            .select({ status: schema.event.status })
            .from(schema.event);
          const states = await tx
            .select({ state: schema.production.state })
            .from(schema.production);
          seen.push({
            orgId: ctx.orgId,
            events: rows.length,
            cancelled: rows.filter((r) => r.status === 'cancelled').length,
            completed: states.filter((r) => r.state === 'completed').length,
            mapped:
              ids.get(p.handles.cancelledEvent) !== p.handles.cancelledEvent,
          });
        },
      });
      try {
        const [org] = await seedSyntheticOrgs(pool, [plan]);
        expect(seen).toEqual([
          {
            orgId: org?.orgId,
            events: plan.rows.event.length,
            cancelled: 0,
            completed: 0,
            mapped: true,
          },
        ]);
        expect(
          byId(org?.rows.event ?? [], org?.handles.cancelledEvent ?? '').status,
        ).toBe('cancelled');
      } finally {
        steps.pop();
      }
    },
  );

  dbTest(
    'sensitive values never reach an event payload or a log (invariant 10)',
    async ({ freshDb }) => {
      const plan = generateOrg({ seed: 'canary' });
      const secrets: string[] = [];
      const secret = () => {
        const value = canary(`sensitive-${String(secrets.length)}`);
        secrets.push(value);
        return `${SYNTHETIC_SENSITIVE_PREFIX}${value}`;
      };
      for (const row of plan.rows.audition) row.auditionNotes = secret();
      for (const row of plan.rows.leave) row.leaveReason = secret();
      for (const row of plan.rows.attendance) row.attendanceNote = secret();
      expect(secrets.length).toBeGreaterThan(10);

      const capture = captureLogs();
      // Whatever seeding prints itself, on any stream.
      const spies = [process.stdout, process.stderr].map((stream) =>
        vi.spyOn(stream, 'write').mockImplementation((chunk) => {
          capture.destination.write(String(chunk));
          return true;
        }),
      );
      let org: SeededOrg | undefined;
      try {
        [org] = await seedSyntheticOrgs(freshDb.appPool(), [plan]);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      if (!org) throw new Error('one org');
      // And what a caller logging the result through the redacting logger would see.
      const log = createLogger({
        clock: new FixedClock(SYNTHETIC_ANCHOR),
        policy: redactionPolicy(sensitiveColumns(schema)),
        level: 'trace',
        destination: capture.destination,
      });
      log.info(
        {
          audition: org.rows.audition,
          leave: org.rows.leave,
          attendance: org.rows.attendance,
        },
        'seeded',
      );
      // The values were stored.
      expect(canonical(org.rows)).toContain(secrets[0]);
      const events = await asOrg(freshDb.appPool(), org.orgId, (client) =>
        drizzle({ client, schema }).select().from(schema.domainEvent),
      );
      expect(events.map((e) => e.type)).toEqual(
        expect.arrayContaining([
          'audition.created',
          'leave.requested',
          'attendance.recorded',
        ]),
      );
      expectNoCanaries(events, secrets);
      expectNoCanaries(capture.text(), secrets);
    },
  );

  // Ceilings include the test database's own setup.
  dbTest(
    'seeds tiny in under 20 s',
    { timeout: 20_000 },
    async ({ freshDb }) => {
      await seedSyntheticOrgs(freshDb.appPool(), [
        generateOrg({ seed: 'speed' }),
      ]);
    },
  );

  dbTest(
    'seeds reference in under 180 s',
    { timeout: 180_000 },
    async ({ freshDb }) => {
      const plan = generateOrg({
        seed: 'reference-0',
        shape: PRESETS.reference,
      });
      const [org] = await seedSyntheticOrgs(freshDb.appPool(), [plan]);
      if (!org) throw new Error('one org');
      expectMatches(plan, org);
      expect(validateSyntheticOrg(org)).toEqual([]);
    },
  );

  dbTest(
    'seeds four more reference seeds',
    { timeout: 720_000 },
    async ({ freshDb }) => {
      const plans = [1, 2, 3, 4].map((n) =>
        generateOrg({ seed: `reference-${String(n)}`, shape: 'reference' }),
      );
      // Each org is its own transaction, and mostly waits on round trips, so seed them side by side.
      const pool = freshDb.appPool();
      const orgs = await Promise.all(
        plans.map((plan) => seedSyntheticOrgs(pool, [plan])),
      );
      expect(orgs.flat()).toHaveLength(plans.length);
      for (const org of orgs.flat())
        expect(validateSyntheticOrg(org)).toEqual([]);
    },
  );
});
