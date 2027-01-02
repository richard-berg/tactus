import { FixedClock, timeContext, type Temporal } from '@tactus/clock';
import {
  getAttendancePolicy,
  getConfiguredAttendancePolicy,
  schema,
} from '@tactus/db';
import { ATTENDANCE_POLICY_PRESETS } from '@tactus/domain';
import { dbTest, type FreshDb } from '@tactus/test-db';
import {
  ORG_A,
  ORG_A_SEASONS,
  ORG_B,
  ORG_B_EVENTS,
  ORG_B_PRODUCTIONS,
  POLICY_ENSEMBLE,
  POLICY_EVENTS,
  POLICY_PRODUCTIONS,
  seedPolicyScenarios,
  SYNTHETIC_NOW,
  SYNTHETIC_OPERATOR,
} from '@tactus/test-db/fixtures';
import { expect } from 'vitest';
import { CommandNotFound } from '../errors.ts';
import { runCommand, withReadTransaction } from '../run.ts';
import {
  createProductionCommand,
  transitionProductionCommand,
} from '../schedule/productions.ts';
import { context } from '../testing/fixtures.ts';
import {
  configureAttendancePolicyCommand,
  evaluateAttendancePolicy,
} from './policy.ts';

const base = {
  ...ATTENDANCE_POLICY_PRESETS.cantori,
  ensembleId: POLICY_ENSEMBLE,
};
const boundary = SYNTHETIC_NOW.add({ hours: 1 });
const before = boundary.subtract({ microseconds: 1 });
const adopted = POLICY_PRODUCTIONS.marked;
const anchor = POLICY_EVENTS.marked.r1;
const ctx = (instant?: Temporal.Instant) =>
  context({
    ...timeContext(new FixedClock(SYNTHETIC_NOW), instant ? { instant } : null),
    orgId: ORG_A,
    actor: { kind: 'person', id: SYNTHETIC_OPERATOR },
  });

async function setup(freshDb: FreshDb) {
  await seedPolicyScenarios(await freshDb.migrator());
  const pool = freshDb.appPool();
  const save = (changes: Record<string, unknown> = {}) =>
    runCommand(pool, ctx(), configureAttendancePolicyCommand, {
      ...base,
      ...changes,
    });
  const read = (
    instant: Temporal.Instant,
    anchorEventId = anchor,
    versionId?: string,
  ) => {
    const readCtx = ctx(instant);
    return withReadTransaction(pool, readCtx, (tx) =>
      evaluateAttendancePolicy(
        tx,
        { ...readCtx, orgId: ORG_A },
        { anchorEventId, ...(versionId ? { versionId } : {}) },
      ),
    );
  };
  const state = (orgId: string = ORG_A) =>
    withReadTransaction(pool, { ...ctx(), orgId }, async (tx) => ({
      versions: await tx
        .select()
        .from(schema.attendancePolicyVersion)
        .orderBy(schema.attendancePolicyVersion.revision),
      adoptions: await tx.select().from(schema.attendancePolicyAdoption),
      events: await tx.select().from(schema.domainEvent),
      policy: await getAttendancePolicy(tx, POLICY_ENSEMBLE),
    }));
  return { save, read, state, pool };
}

dbTest(
  'production scope grandfathers by default, supports selected adoption and read-only comparison',
  async ({ freshDb }) => {
    const { save, read, state } = await setup(freshDb);
    await save();
    const changes = {
      name: 'New policy',
      effectiveAt: boundary.toString(),
      atRiskThreshold: '5',
    };
    await save(changes);
    const snapshot = await state();
    expect(snapshot.policy?.name).toBe(base.name);
    expect(snapshot.versions).toHaveLength(2);
    expect(snapshot.adoptions).toEqual([]);
    expect((await read(boundary)).ladder?.name).toBe(base.name);
    const alternative = snapshot.versions[1]?.id;
    if (!alternative) throw new Error('missing alternative');
    expect((await read(before, anchor, alternative)).atRisk.threshold).toBe(
      '5',
    );
    expect(await state()).toEqual(snapshot);
    const apply = { ...changes, adoptProductionIds: [adopted, adopted] };
    expect((await save(apply)).changed).toBe(true);
    expect((await save(apply)).changed).toBe(false);
    expect((await read(before)).atRisk.threshold).toBe('3');
    expect((await read(boundary)).atRisk.threshold).toBe('5');
    expect(
      (await read(boundary, POLICY_EVENTS.retreat.r1)).atRisk.threshold,
    ).toBe('3');
    const current = await state();
    expect(current.versions).toHaveLength(3);
    expect(current.events).toHaveLength(3);
    expect(current.adoptions).toMatchObject([
      {
        orgId: ORG_A,
        productionId: adopted,
        versionId: current.versions[2]?.id,
      },
    ]);
    expect(current.events.map((event) => event.type)).toEqual(
      Array<string>(3).fill('attendance_policy.configured'),
    );
    expect(await state(ORG_B)).toEqual({
      versions: [],
      adoptions: [],
      events: [],
      policy: null,
    });
    await expect(
      read(boundary, ORG_B_EVENTS.winter.concert, alternative),
    ).rejects.toBeInstanceOf(CommandNotFound);
    await expect(read(boundary, anchor, ORG_B)).rejects.toBeInstanceOf(
      CommandNotFound,
    );
  },
);

dbTest(
  'ensemble-wide rules use effective order and the last revision wins an instant tie',
  async ({ freshDb }) => {
    const { save, read } = await setup(freshDb);
    await save();
    const change = { scope: 'season', effectiveAt: boundary.toString() };
    await save({ ...change, name: 'First' });
    await save({ ...change, name: 'Second' });
    expect((await read(before)).ladder?.name).toBe(base.name);
    expect((await read(boundary)).ladder?.name).toBe('Second');
    expect(
      (await read(SYNTHETIC_NOW.subtract({ microseconds: 1 }))).ladder,
    ).toBeNull();
  },
);

dbTest(
  'rejects foreign productions and inappropriate adoption without writing any part of the edit',
  async ({ freshDb }) => {
    const { save, state } = await setup(freshDb);
    await expect(
      save({ adoptProductionIds: [adopted, ORG_B_PRODUCTIONS.winter] }),
    ).rejects.toBeInstanceOf(CommandNotFound);
    await expect(
      save({ scope: 'season', adoptProductionIds: [adopted] }),
    ).rejects.toMatchObject({ code: 'adoption_requires_production_scope' });
    await expect(
      save({ effectiveAt: '2027-01-01T00:00:00.0000001Z' }),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    expect(await state()).toEqual({
      versions: [],
      adoptions: [],
      events: [],
      policy: null,
    });
  },
);

dbTest(
  'scheduled changes stay out of the legacy projection until an authorized refresh',
  async ({ freshDb }) => {
    const { save, read, state, pool } = await setup(freshDb);
    const effectiveAt = boundary.toString();
    const legacy = () =>
      withReadTransaction(pool, ctx(), (tx) =>
        getConfiguredAttendancePolicy(tx, POLICY_ENSEMBLE),
      );
    await expect(save({ effectiveAt })).rejects.toMatchObject({
      code: 'initial_policy_must_be_active',
    });
    expect(await legacy()).toBeNull();
    await save();
    const updated = { ...base, name: 'Scheduled' };
    await save({ ...updated, effectiveAt });
    expect((await save({ ...updated, effectiveAt })).changed).toBe(false);
    expect((await legacy())?.name).toBe(base.name);
    const atActivation = {
      ...ctx(),
      ...timeContext(new FixedClock(boundary), null),
    };
    const { productionId } = await runCommand(
      pool,
      atActivation,
      createProductionCommand,
      {
        name: 'Synthetic new production',
        state: 'confirmed',
        ensembleId: POLICY_ENSEMBLE,
        seasonId: ORG_A_SEASONS['2026-27'],
      },
    );
    const effective = (id?: string) =>
      withReadTransaction(pool, atActivation, (tx) =>
        getAttendancePolicy(tx, POLICY_ENSEMBLE, null, id),
      );
    expect((await effective(productionId))?.name).toBe(updated.name);
    expect((await effective())?.name).toBe(updated.name);
    expect((await read(boundary)).ladder?.name).toBe(base.name);
    expect((await legacy())?.name).toBe(base.name);
    expect(
      (
        await runCommand(
          pool,
          atActivation,
          configureAttendancePolicyCommand,
          updated,
        )
      ).changed,
    ).toBe(true);
    expect((await legacy())?.name).toBe(updated.name);
    // The old binary cannot express this difference, even after refresh.
    expect((await read(boundary)).ladder?.name).toBe(base.name);
    expect((await state()).versions).toHaveLength(3);
    await runCommand(pool, atActivation, transitionProductionCommand, {
      productionId,
      to: 'cancelled',
    });
    await expect(
      runCommand(pool, atActivation, configureAttendancePolicyCommand, {
        ...updated,
        adoptProductionIds: [productionId],
      }),
    ).rejects.toMatchObject({ code: 'inactive_production' });
    expect((await state()).versions).toHaveLength(3);
  },
);

dbTest(
  'an edit before the original configuration cannot replace the grandfathered policy',
  async ({ freshDb }) => {
    const { save, read, state } = await setup(freshDb);
    await save();
    const original = await state();
    const earlier = SYNTHETIC_NOW.subtract({ microseconds: 1 });
    await expect(
      save({ name: 'Earlier', effectiveAt: earlier.toString() }),
    ).rejects.toMatchObject({ code: 'policy_history_unavailable' });
    expect(await state()).toEqual(original);
    expect((await read(earlier)).ladder).toBeNull();
    expect((await read(SYNTHETIC_NOW)).ladder?.name).toBe(base.name);
  },
);

dbTest(
  'backdating a later edit still requires adoption for productions created before the save',
  async ({ freshDb }) => {
    const { save, pool } = await setup(freshDb);
    await save();
    const when = (at: Temporal.Instant) => ({
      ...ctx(),
      ...timeContext(new FixedClock(at), null),
    });
    const { productionId } = await runCommand(
      pool,
      when(before),
      createProductionCommand,
      {
        name: 'Synthetic intervening production',
        state: 'confirmed',
        ensembleId: POLICY_ENSEMBLE,
        seasonId: ORG_A_SEASONS['2026-27'],
      },
    );
    const update = {
      ...base,
      name: 'Backdated',
      effectiveAt: SYNTHETIC_NOW.add({ minutes: 1 }).toString(),
    };
    const current = (id?: string) =>
      withReadTransaction(pool, when(boundary), (tx) =>
        getAttendancePolicy(tx, POLICY_ENSEMBLE, null, id),
      );
    await runCommand(
      pool,
      when(boundary),
      configureAttendancePolicyCommand,
      update,
    );
    expect((await current())?.name).toBe(update.name);
    expect((await current(productionId))?.name).toBe(base.name);
    await runCommand(pool, when(boundary), configureAttendancePolicyCommand, {
      ...update,
      adoptProductionIds: [productionId],
    });
    expect((await current(productionId))?.name).toBe(update.name);
  },
);
