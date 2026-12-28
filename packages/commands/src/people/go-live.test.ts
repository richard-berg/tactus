// Target: packages/commands/src/people/go-live.test.ts
// Org lifecycle (#58): org.go_live, the go-live gates (R8), getOrgLifecycle(), requireEvaluation(),
// and the FOR SHARE / FOR UPDATE handshake between them.
import { FixedClock, Temporal } from '@tactus/clock';
import { getOrgLifecycle, NoCurrentOrgError, schema } from '@tactus/db';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  PERSON_LINKED,
  seedOrgs,
  SYNTHETIC_OPERATOR,
  withNow,
} from '@tactus/test-db/fixtures';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Client } from 'pg';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { CommandContext } from '../context.ts';
import { defineCommand } from '../define.ts';
import { CommandForbidden } from '../errors.ts';
import { commands } from '../registry.ts';
import { runCommand } from '../run.ts';
import { context } from '../testing/fixtures.ts';
import { GO_LIVE_GATES, type GoLiveGate } from './go-live-gates.ts';
import { goLive, goLiveCommand, makeGoLiveCommand } from './go-live.ts';
import { requireEvaluation } from './lifecycle.ts';

const OPERATOR = { kind: 'person', id: SYNTHETIC_OPERATOR } as const;
/** Microsecond-exact, so the instant survives Postgres unchanged. */
const T1 = Temporal.Instant.from('2026-11-02T10:11:12.345678Z');
const T2 = Temporal.Instant.from('2026-11-03T09:00:00.000001Z');
const LOCK_NOT_AVAILABLE = '55P03';
const ungated = makeGoLiveCommand({ gates: [] });

function inOrg(overrides: Partial<CommandContext> = {}): CommandContext {
  return context({
    orgId: ORG_A,
    actor: OPERATOR,
    clock: new FixedClock(T1),
    ...overrides,
  });
}

async function seeded(freshDb: FreshDb) {
  const migrator = await freshDb.migrator();
  await seedOrgs(migrator);
  return { migrator, pool: freshDb.appPool() };
}

/** The tenant's lifecycle, read as the migrator. */
function lifecycle(migrator: Client, orgId = ORG_A) {
  return asTenant(migrator, orgId, () =>
    getOrgLifecycle(drizzle({ client: migrator })),
  );
}

/** The org.went_live events in a tenant. */
function wentLiveEvents(migrator: Client, orgId = ORG_A) {
  return asTenant(migrator, orgId, () =>
    drizzle({ client: migrator })
      .select({
        payload: schema.domainEvent.payload,
        xactId: schema.domainEvent.xactId,
      })
      .from(schema.domainEvent)
      .where(eq(schema.domainEvent.type, 'org.went_live')),
  );
}

/**
 * Test-only commands that hold their transaction open until `release()`, to test the row locks.
 * requireEvaluation() locks the org row FOR SHARE, which assigns a transaction ID, so a command
 * that calls it without writing needs allowNoEvent.
 */
function holding(run: 'require_evaluation' | 'go_live') {
  let release = () => {};
  let locked = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const isLocked = new Promise<void>((resolve) => (locked = resolve));
  const command = defineCommand({
    type: `synthetic.hold_${run}`,
    scope: 'org',
    input: z.object({}),
    authorize: () => Promise.resolve(),
    allowNoEvent: true,
    async handler(tx, ctx) {
      if (run === 'require_evaluation') await requireEvaluation(tx);
      else await goLive(tx, ctx, { confirmSlug: 'org-a' }, { gates: [] });
      locked();
      await released;
      return null;
    },
  });
  return { command, release, isLocked };
}

/** New app connections in this database give up on a row lock after 200 ms. */
async function shortLockTimeout(migrator: Client) {
  const { rows } = await migrator.query<{ name: string }>(
    'select current_database() as name',
  );
  await migrator.query(
    `alter database "${rows[0]?.name ?? ''}" set lock_timeout = '200ms'`,
  );
}

describe('go-live gates (R8, NEW-58-2)', () => {
  test('the registered command is gated by GO_LIVE_GATES', () => {
    expect(commands).toContain(goLiveCommand);
    expect(GO_LIVE_GATES.map((gate) => gate.id)).toEqual([
      'notification_preferences',
      'one_click_unsubscribe',
      'open_tracking_setting',
    ]);
  });

  dbTest(
    'with every gate unmet, a valid confirmation is rejected and nothing changes',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await expect(
        runCommand(pool, inOrg(), goLiveCommand, { confirmSlug: 'org-a' }),
      ).rejects.toMatchObject({
        code: 'go_live_gated',
        status: 409,
        problemDetails: {
          gates: [
            'notification_preferences',
            'one_click_unsubscribe',
            'open_tracking_setting',
          ],
        },
      });
      expect((await lifecycle(migrator)).status).toBe('evaluation');
      expect(await wentLiveEvents(migrator)).toEqual([]);
    },
  );

  dbTest('only the unmet gates are listed', async ({ freshDb }) => {
    const { pool } = await seeded(freshDb);
    const gates: GoLiveGate[] = [
      { id: 'gate_a', owner: '#1', satisfied: true },
      { id: 'gate_b', owner: '#2', satisfied: false },
      { id: 'gate_c', owner: '#3', satisfied: false },
    ];
    await expect(
      runCommand(pool, inOrg(), makeGoLiveCommand({ gates }), {
        confirmSlug: 'org-a',
      }),
    ).rejects.toMatchObject({
      code: 'go_live_gated',
      problemDetails: { gates: ['gate_b', 'gate_c'] },
    });
  });
});

describe('org.go_live (NEW-58-1)', () => {
  dbTest(
    'makes the tenant live at the command instant, emits org.went_live, and audits it in the same transaction',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      const result = await runCommand(pool, inOrg(), ungated, {
        confirmSlug: 'org-a',
      });
      expect(result.wentLiveAt.toString()).toBe(T1.toString());
      const after = await lifecycle(migrator);
      expect(after.status).toBe('live');
      expect(after.wentLiveAt?.toString()).toBe(T1.toString());
      const events = await wentLiveEvents(migrator);
      expect(events.map((e) => e.payload)).toEqual([{ orgId: ORG_A }]);
      const audit = await withNow(migrator, () =>
        drizzle({ client: migrator })
          .select({ xactId: schema.globalAuditLog.xactId })
          .from(schema.globalAuditLog)
          .where(
            and(
              eq(schema.globalAuditLog.tableName, 'org'),
              eq(schema.globalAuditLog.rowId, ORG_A),
              eq(schema.globalAuditLog.op, 'update'),
            ),
          ),
      );
      expect(audit.map((row) => row.xactId)).toEqual([events[0]?.xactId]);
    },
  );

  dbTest(
    'a confirmation that isn’t exactly the slug is rejected, and nothing changes',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const confirmSlug of ['org-b', 'ORG-A', 'org-a ']) {
        await expect(
          runCommand(pool, inOrg(), ungated, { confirmSlug }),
          confirmSlug,
        ).rejects.toMatchObject({ code: 'confirmation_mismatch', status: 422 });
      }
      expect((await lifecycle(migrator)).status).toBe('evaluation');
      expect(await wentLiveEvents(migrator)).toEqual([]);
    },
  );

  dbTest(
    'going live twice is rejected, and went_live_at keeps its first value',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await runCommand(pool, inOrg(), ungated, { confirmSlug: 'org-a' });
      await expect(
        runCommand(pool, inOrg({ clock: new FixedClock(T2) }), ungated, {
          confirmSlug: 'org-a',
        }),
      ).rejects.toMatchObject({ code: 'org_already_live', status: 409 });
      expect((await lifecycle(migrator)).wentLiveAt?.toString()).toBe(
        T1.toString(),
      );
      expect(await wentLiveEvents(migrator)).toHaveLength(1);
    },
  );

  dbTest(
    'without operator or admin access go-live is forbidden, and nothing changes',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      for (const actor of [
        { kind: 'person', id: PERSON_LINKED },
        { kind: 'service_account', id: '01920000-0000-7000-8000-0000000058a1' },
        { kind: 'anonymous' },
      ] as const) {
        await expect(
          runCommand(pool, inOrg({ actor }), ungated, { confirmSlug: 'org-a' }),
          actor.kind,
        ).rejects.toBeInstanceOf(CommandForbidden);
      }
      expect((await lifecycle(migrator)).status).toBe('evaluation');
    },
  );

  dbTest('it acts only on the tenant org', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    await runCommand(pool, inOrg({ orgId: ORG_B }), ungated, {
      confirmSlug: 'org-b',
    });
    expect((await lifecycle(migrator, ORG_B)).status).toBe('live');
    expect((await lifecycle(migrator, ORG_A)).status).toBe('evaluation');
  });
});

describe('getOrgLifecycle() and requireEvaluation()', () => {
  const check = defineCommand({
    type: 'synthetic.require_evaluation',
    scope: 'org',
    input: z.object({}),
    authorize: () => Promise.resolve(),
    allowNoEvent: true,
    handler: async (tx) => {
      await requireEvaluation(tx);
      return null;
    },
  });
  const checkWithoutTenant = defineCommand({
    type: 'synthetic.require_evaluation_platform',
    scope: 'platform',
    input: z.object({}),
    authorize: () => Promise.resolve(),
    handler: async (tx) => {
      await requireEvaluation(tx);
      return null;
    },
  });

  dbTest(
    'they read the tenant’s status; requireEvaluation refuses a live org',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      expect(await lifecycle(migrator)).toEqual({
        status: 'evaluation',
        wentLiveAt: null,
      });
      await expect(runCommand(pool, inOrg(), check, {})).resolves.toBeNull();
      await runCommand(pool, inOrg(), ungated, { confirmSlug: 'org-a' });
      await expect(runCommand(pool, inOrg(), check, {})).rejects.toMatchObject({
        code: 'org_not_in_evaluation',
        status: 409,
      });
    },
  );

  dbTest('with no tenant, both throw', async ({ freshDb }) => {
    const { migrator, pool } = await seeded(freshDb);
    await expect(
      withNow(migrator, () => getOrgLifecycle(drizzle({ client: migrator }))),
    ).rejects.toBeInstanceOf(NoCurrentOrgError);
    await expect(
      runCommand(pool, inOrg({ orgId: null }), checkWithoutTenant, {}),
    ).rejects.toBeInstanceOf(NoCurrentOrgError);
  });

  dbTest(
    'go-live waits for a transaction that called requireEvaluation()',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await shortLockTimeout(migrator);
      const hold = holding('require_evaluation');
      const held = runCommand(pool, inOrg(), hold.command, {});
      try {
        await hold.isLocked;
        await expect(
          runCommand(pool, inOrg(), ungated, { confirmSlug: 'org-a' }),
        ).rejects.toMatchObject({ cause: { code: LOCK_NOT_AVAILABLE } });
      } finally {
        hold.release();
      }
      await held;
      await expect(
        runCommand(pool, inOrg(), ungated, { confirmSlug: 'org-a' }),
      ).resolves.toMatchObject({});
    },
  );

  dbTest(
    'requireEvaluation() waits for an uncommitted go-live, then refuses',
    async ({ freshDb }) => {
      const { migrator, pool } = await seeded(freshDb);
      await shortLockTimeout(migrator);
      const hold = holding('go_live');
      const held = runCommand(pool, inOrg(), hold.command, {});
      try {
        await hold.isLocked;
        await expect(
          runCommand(pool, inOrg(), check, {}),
        ).rejects.toMatchObject({ cause: { code: LOCK_NOT_AVAILABLE } });
      } finally {
        hold.release();
      }
      await held;
      await expect(runCommand(pool, inOrg(), check, {})).rejects.toMatchObject({
        code: 'org_not_in_evaluation',
      });
    },
  );
});
