import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { generateOrg } from './generate.ts';
import { generateOrgs, LOAD_SET } from './generate-orgs.ts';
import { GENERATION_STAGES } from './pipeline.ts';
import { PRESETS } from './shape.ts';
import { required } from './stages/context.ts';
import type { SyntheticOrg } from './types.ts';
import { validateSyntheticOrg } from './validate.ts';

function first(plans: Iterable<SyntheticOrg>): SyntheticOrg {
  for (const plan of plans) return plan;
  throw new Error('expected a synthetic plan');
}

function sharedPlan(): SyntheticOrg {
  for (const plan of generateOrgs({
    seed: 'external-validation',
    count: 3,
    sharedPersonRate: 0.5,
  })) {
    if ((plan.externalPersonPlanIds?.length ?? 0) > 0) return plan;
  }
  throw new Error('expected a shared person');
}

function rejectsReferences(plan: SyntheticOrg): void {
  assert.ok(
    validateSyntheticOrg(plan).some((p) => p.startsWith('references:')),
  );
}

test('advancing once generates exactly one org', () => {
  const stage = required(GENERATION_STAGES[0]);
  const generate = vi.spyOn(stage, 'generate');
  const plans = generateOrgs({ seed: 'lazy', count: 1000 });

  assert.equal(generate.mock.calls.length, 0);
  const plan = first(plans);
  assert.equal(plan.seed, 'lazy/0');
  assert.equal(generate.mock.calls.length, 1);
  generate.mockRestore();
});

test('unshared plans preserve standalone output and serialization', () => {
  const options = { seed: 'standalone', count: 4 };
  const plans = [...generateOrgs(options)];

  assert.equal(plans.length, 4);
  for (const [i, plan] of plans.entries()) {
    const standalone = generateOrg({ seed: `standalone/${String(i)}` });
    assert.deepEqual(plan, standalone);
    assert.equal(JSON.stringify(plan), JSON.stringify(standalone));
    assert.equal('externalPersonPlanIds' in plan, false);
  }

  assert.deepEqual([...generateOrgs(options)], plans);
  assert.deepEqual([...generateOrgs({ ...options, count: 0 })], []);
});

test('custom sizes and anchors preserve standalone generation', () => {
  const anchor = generateOrg({ seed: 'anchor' }).anchor.add({ hours: 24 });
  const shape = { ...PRESETS.tiny, activeMembers: 18 };

  const plan = first(
    generateOrgs({
      seed: 'custom',
      count: 1,
      anchor,
      shape: PRESETS.tiny,
      sizeMix: [{ activeMembers: 18, share: 1 }],
    }),
  );

  assert.deepEqual(plan, generateOrg({ seed: 'custom/0', shape, anchor }));
});

test('sharing is deterministic and independent of requested count', () => {
  const options = {
    seed: 'prefix',
    count: 4,
    sharedPersonRate: 0.2,
    sizeMix: [
      { activeMembers: 12, share: 0.5 },
      { activeMembers: 18, share: 0.5 },
    ],
  };

  const plans = [...generateOrgs(options)];
  assert.deepEqual([...generateOrgs(options)], plans);
  assert.deepEqual(
    [...generateOrgs({ ...options, count: 2 })],
    plans.slice(0, 2),
  );
});

test('shared links have exactly one earlier owner and one borrower', () => {
  const owners = new Set<string>();
  const borrowed = new Set<string>();
  let linked = 0;
  let shared = 0;

  for (const plan of generateOrgs({
    seed: 'sharing',
    count: 50,
    shape: 'tiny',
    sharedPersonRate: 0.05,
  })) {
    assert.deepEqual(validateSyntheticOrg(plan), []);

    const external = new Set(plan.externalPersonPlanIds ?? []);
    const local = new Set(plan.rows.person.map((row) => row.id));
    const seen = new Set<string>();

    for (const row of plan.rows.orgPerson) {
      if (row.personId === null) continue;
      const id = row.personId;
      linked++;
      assert.equal(seen.has(id), false);
      seen.add(id);

      if (external.has(id)) {
        assert.ok(owners.has(id));
        assert.equal(local.has(id), false);
        assert.equal(borrowed.has(id), false);
        borrowed.add(id);
        shared++;
      } else {
        assert.ok(local.has(id));
      }
    }

    assert.deepEqual(seen, new Set([...local, ...external]));
    for (const { id } of plan.rows.person) {
      assert.equal(owners.has(id), false);
      owners.add(id);
    }
  }

  assert.ok(shared / linked >= 0.03);
  assert.ok(shared / linked <= 0.07);
});

test('the first 200 load plans have the specified distribution', () => {
  let total = 0;
  let count = 0;
  const sizes = new Map<number, number>();

  for (const plan of generateOrgs({
    ...LOAD_SET,
    seed: 'load',
    count: 200,
  })) {
    assert.equal(plan.shape.pastSeasons, 2);
    const size = plan.shape.activeMembers;
    sizes.set(size, (sizes.get(size) ?? 0) + 1);
    total += size;
    count++;
  }

  assert.equal(count, 200);
  assert.equal(total / count, 97);
  assert.deepEqual(
    sizes,
    new Map([
      [30, 60],
      [60, 60],
      [100, 40],
      [200, 30],
      [400, 10],
    ]),
  );
  assert.equal(PRESETS.reference.pastSeasons, 3);
}, 180_000);

test('invalid generation options fail on advancement', () => {
  const base = { seed: 'invalid', count: 1 };

  for (const options of [
    { ...base, count: -1 },
    { ...base, count: 1.5 },
    { ...base, sharedPersonRate: -0.01 },
    { ...base, sharedPersonRate: 1.01 },
    { ...base, sizeMix: [] },
    { ...base, sizeMix: [{ activeMembers: 0, share: 1 }] },
    { ...base, sizeMix: [{ activeMembers: 12, share: 0.8 }] },
  ]) {
    assert.throws(() => generateOrgs(options).next());
  }
});

test('external declarations must be exact and disjoint', () => {
  const plan = sharedPlan();
  const ids = required(plan.externalPersonPlanIds);
  const id = required(ids[0]);
  const local = required(plan.rows.person[0]);
  const unused = generateOrg({ seed: 'unused' }).orgId;

  assert.deepEqual(validateSyntheticOrg(plan), []);

  for (const externalPersonPlanIds of [
    [],
    [...ids, id],
    [...ids, unused],
    [...ids, local.id],
    [...ids, plan.orgId],
    [...ids, 'invalid'],
  ]) {
    rejectsReferences({ ...plan, externalPersonPlanIds });
  }
});

test('duplicate external links and orphaned local people fail', () => {
  const plan = sharedPlan();
  const id = required(required(plan.externalPersonPlanIds)[0]);
  const local = required(plan.rows.person[0]);
  const row = required(
    plan.rows.orgPerson.find((p) => p.personId === local.id),
  );

  row.personId = id;
  rejectsReferences(plan);

  row.personId = null;
  rejectsReferences(plan);
});

test('external IDs cannot satisfy unrelated foreign keys', () => {
  const plan = sharedPlan();
  const id = required(required(plan.externalPersonPlanIds)[0]);
  const assignment = required(plan.rows.sectionAssignment[0]);

  assignment.orgPersonId = id;
  rejectsReferences(plan);
});
