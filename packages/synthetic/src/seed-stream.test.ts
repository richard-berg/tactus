import { dbTest } from '@tactus/test-db';
import { expect, test } from 'vitest';
import {
  generateOrg,
  seedSyntheticOrgs,
  validateSyntheticOrg,
  type SyntheticOrg,
} from './index.ts';
import { scheduleOrgs } from './seed/schedule.ts';

function sharedPlans(
  guestSeed = 'shared-guest',
): [SyntheticOrg, SyntheticOrg, string] {
  const owner = generateOrg({ seed: 'shared-owner' });
  const guest = generateOrg({ seed: guestSeed });
  const member = (plan: SyntheticOrg) =>
    plan.rows.orgPerson.find((row) => row.personId !== null);

  const id = member(owner)?.personId;
  const row = member(guest);
  if (!id || !row?.personId) throw new Error('expected linked members');

  const replaced = row.personId;
  guest.rows.person = guest.rows.person.filter((p) => p.id !== replaced);
  const profile = member(owner);
  if (!profile) throw new Error('Missing owner');
  row.givenName = profile.givenName;
  row.familyName = profile.familyName;
  row.preferredName = profile.preferredName;
  row.email = profile.email;
  row.phone = profile.phone;
  row.birthday = profile.birthday;
  row.personId = id;
  guest.externalPersonPlanIds = [id];
  return [owner, guest, id];
}

test('accepts only declared, distinct external person references', () => {
  const [owner, guest, id] = sharedPlans();
  expect(validateSyntheticOrg(guest)).toEqual([]);
  expect(
    validateSyntheticOrg({
      ...guest,
      externalPersonPlanIds: [],
    }),
  ).not.toEqual([]);
  expect(
    validateSyntheticOrg({
      ...guest,
      externalPersonPlanIds: [id, id],
    }),
  ).not.toEqual([]);
  expect(
    validateSyntheticOrg({
      ...owner,
      externalPersonPlanIds: [id],
    }),
  ).not.toEqual([]);
});

test('rejects missing owners and duplicate ownership', async () => {
  const [owner, guest] = sharedPlans();
  const execute = () =>
    Promise.resolve({ planToActual: new Map<string, string>() });

  for (const plans of [[guest], [guest, owner], [owner, owner]]) {
    await expect(scheduleOrgs(plans, 2, execute)).rejects.toMatchObject({
      code: 'invalid_plan',
    });
  }
});

test('runs independent work while a consumer waits for its owner', async () => {
  const [owner, guest, id] = sharedPlans();
  const other = generateOrg({ seed: 'independent' });
  const started: string[] = [];
  let release: () => void = () => {
    throw new Error('missing resolver');
  };
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const result = await scheduleOrgs(
    [owner, guest, other],
    2,
    async (plan, external) => {
      started.push(plan.orgId);
      if (plan.orgId === owner.orgId) await gate;
      if (plan.orgId === other.orgId) release();
      if (plan.orgId === guest.orgId)
        expect(external.get(id)).toBe('committed');
      return {
        orgId: plan.orgId,
        planToActual: new Map([[id, 'committed']]),
      };
    },
  );

  expect(started).toEqual([owner.orgId, other.orgId, guest.orgId]);
  expect(result.map((org) => org.orgId)).toEqual([
    owner.orgId,
    guest.orgId,
    other.orgId,
  ]);
});

test('drains concurrent work and stops consuming after failure', async () => {
  const plans = ['first', 'second', 'third'].map((seed) =>
    generateOrg({ seed }),
  );
  let started = 0;
  let finished = false;
  let consumed = 0;
  function* inputs() {
    for (const plan of plans) {
      consumed++;
      yield plan;
    }
  }

  await expect(
    scheduleOrgs(inputs(), 2, async () => {
      started++;
      if (started === 1) throw new Error('seed failed');
      await Promise.resolve();
      await Promise.resolve();
      finished = true;
      return { planToActual: new Map<string, string>() };
    }),
  ).rejects.toThrow('seed failed');

  expect(started).toBe(2);
  expect(finished).toBe(true);
  expect(consumed).toBe(2);
});

dbTest(
  'shares one committed person across two orgs',
  async ({ freshDb }) => {
    const [owner, guest, id] = sharedPlans();
    const pool = freshDb.appPool();

    const [a, b] = await seedSyntheticOrgs(pool, [owner, guest], {
      concurrency: 2,
    });
    if (!a || !b) throw new Error('expected two seeded orgs');

    const actual = a.planToActual.get(id);
    if (!actual) throw new Error('expected owner mapping');

    expect(b.planToActual.get(id)).toBe(actual);
    for (const org of [a, b]) {
      expect(validateSyntheticOrg(org)).toEqual([]);
      expect(
        org.rows.orgPerson.filter((p) => p.personId === actual),
      ).toHaveLength(1);
    }

    const migrator = await freshDb.migrator();
    const links = await migrator.query<{ linked_org_id: string }>(
      'select linked_org_id from person_org_link where person_id = $1',
      [actual],
    );
    expect(links.rows.map((row) => row.linked_org_id).sort()).toEqual(
      [a.orgId, b.orgId].sort(),
    );

    // A previous invocation's actual database ID grants no ownership.
    const [, forged] = sharedPlans();
    const member = forged.rows.orgPerson.find((p) => p.personId === id);
    if (!member) throw new Error('expected shared member');
    member.personId = actual;
    forged.externalPersonPlanIds = [actual];
    await expect(seedSyntheticOrgs(pool, [forged])).rejects.toMatchObject({
      code: 'invalid_plan',
    });
  },
  60000,
);

test('only synthetic evaluation plans can share identities', async () => {
  for (const side of [0, 1]) {
    for (const reason of ['live', 'slug']) {
      const [owner, guest, id] = sharedPlans();
      const target = side === 0 ? owner : guest;
      const org = target.rows.org[0];
      if (!org) throw new Error('missing org');
      if (reason === 'live') target.status = 'live';
      else org.slug = 'unrelated';
      await expect(
        scheduleOrgs([owner, guest], 2, () =>
          Promise.resolve({
            planToActual: new Map([[id, 'committed']]),
          }),
        ),
      ).rejects.toMatchObject({ code: 'invalid_plan' });
    }
  }
});

test('a producer cannot change sharing identities or eligibility after yielding', async () => {
  const [owner, guest, id] = sharedPlans();
  let release: () => void = () => {
    throw new Error('missing resolver');
  };
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  function* inputs() {
    yield owner;
    yield guest;
    guest.status = 'live';
    const org = guest.rows.org[0];
    const person = guest.rows.orgPerson.find((p) => p.personId === id);
    if (!org || !person) throw new Error('missing fixture');
    org.status = 'live';
    org.slug = 'unrelated';
    person.personId = null;
    release();
  }
  const results = await scheduleOrgs(inputs(), 2, async (plan, external) => {
    if (plan.orgId === owner.orgId) await gate;
    else {
      expect(plan.status).toBe('evaluation');
      expect(plan.rows.org[0]?.status).toBe('evaluation');
      expect(plan.rows.org[0]?.slug).toMatch(/^synthetic-/);
      expect(plan.rows.orgPerson.some((p) => p.personId === id)).toBe(true);
      expect(external.get(id)).toBe('committed');
    }
    return { planToActual: new Map([[id, 'committed']]) };
  });
  expect(results).toHaveLength(2);
});

test('an array cannot stand in for an external person identifier', () => {
  const [, guest, id] = sharedPlans();
  const row = guest.rows.orgPerson.find((p) => p.personId === id);
  if (!row) throw new Error('missing fixture');
  Object.assign(row, { personId: [id] });
  expect(validateSyntheticOrg(guest)).not.toEqual([]);
});

test('does not let a second borrower reuse a shared person', async () => {
  const [owner, first, id] = sharedPlans();
  const [, second] = sharedPlans('other-guest');
  const started: string[] = [];
  await expect(
    scheduleOrgs([owner, first, second], 1, (plan) => {
      started.push(plan.orgId);
      return Promise.resolve({ planToActual: new Map([[id, 'actual']]) });
    }),
  ).rejects.toMatchObject({ code: 'invalid_plan' });
  expect(started).toEqual([owner.orgId, first.orgId]);
});
