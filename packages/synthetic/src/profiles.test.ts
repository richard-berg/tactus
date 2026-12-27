import { FixedClock } from '@tactus/clock';
import { expect, test } from 'vitest';
import { generationOptions, parseSeedOptions } from './bin/options.ts';
import { SYNTHETIC_ANCHOR } from './constants.ts';
import { generateOrg } from './generate.ts';
import { generateOrgs } from './generate-orgs.ts';
import { PROFILES, PROFILE_KEYS } from './profiles.ts';
import { rosterRules } from './rosters.ts';
import { validateSyntheticOrg } from './validate.ts';

const seed = 'catalog';
const clock = new FixedClock(SYNTHETIC_ANCHOR);
function options(preset: string) {
  return generationOptions(
    parseSeedOptions(
      ['--seed', seed, '--preset', preset, '--orgs', '11'],
      clock,
    ),
  );
}

test(
  'the CLI catalog streams distinct, valid organizations and wraps in stable order',
  { timeout: 90000 },
  () => {
    const names = new Set<string>();
    const ids = new Set<string>();
    const plans = generateOrgs(options('catalog'));
    for (const key of [...PROFILE_KEYS, 'chamber'] as const) {
      const result = plans.next();
      if (result.done) throw new Error('short catalog');
      const plan = result.value;
      expect(options(key).shape).toBe(key);
      expect(plan.rows.org[0]?.name).toBe(PROFILES[key].name);
      expect(validateSyntheticOrg(plan), key).toEqual([]);
      expect(plan.rows.season.length).toBeGreaterThanOrEqual(4);
      expect(
        plan.rows.sectionAssignment.filter(
          (a) =>
            a.validDuring.to === null &&
            a.ensembleId === plan.rows.ensemble[0]?.id,
        ),
      ).toHaveLength(plan.shape.activeMembers);
      names.add(PROFILES[key].name);
      ids.add(plan.orgId);
    }
    expect(names.size).toBe(10);
    expect(ids.size).toBe(11);
    expect(plans.next().done).toBe(true);
  },
);

test('a quartet has one singer per part with no surprise moves', () => {
  const plan = generateOrg({ seed, shape: 'quartet' });
  expect(generateOrg({ seed, shape: 'quartet' })).toEqual(plan);
  const active = plan.rows.sectionAssignment.filter(
    (a) => a.validDuring.to === null,
  );
  expect(new Set(active.map((a) => a.sectionId)).size).toBe(4);
  expect(
    plan.rows.section
      .filter((s) => s.parentSectionId !== null)
      .map((s) => s.name),
  ).toEqual(['Tenor', 'Lead', 'Baritone', 'Bass']);
  expect(plan.rows.productionSectionOverride).toHaveLength(0);
  expect(() =>
    generateOrgs({
      ...options('quartet'),
      sizeMix: [{ activeMembers: 12, share: 1 }],
    }).next(),
  ).toThrow();
});

test('one cover singer steps in for exactly one call while the roster stays at twelve', () => {
  const plan = generateOrg({ seed, shape: 'professional' });
  const { rows, handles } = plan;
  const pool = rows.personGroup.find((g) => g.name === 'Substitutes');
  const subs = rows.groupMembership
    .filter((m) => m.groupId === pool?.id)
    .map((m) => m.orgPersonId);
  expect(subs).toHaveLength(24);
  const rules = rosterRules(rows, plan.shape.timeZone);
  for (const event of rows.event.filter(
    (e) => e.productionId === handles.currentProduction,
  )) {
    const expected = rules.expected(event);
    expect(expected).toHaveLength(12);
    expect(expected.filter((id) => subs.includes(id))).toHaveLength(
      event.id === handles.nextRehearsal ? 1 : 0,
    );
  }
});

test.each(['union', 'children'] as const)(
  '%s shares singers across two performing ensembles',
  (shape) => {
    const { rows } = generateOrg({ seed, shape });
    expect(rows.ensemble).toHaveLength(2);
    const [main, second] = rows.ensemble;
    const people = (id: string | undefined) =>
      new Set(
        rows.sectionAssignment
          .filter((a) => a.ensembleId === id && a.validDuring.to === null)
          .map((a) => a.orgPersonId),
      );
    const everyone = people(main?.id);
    const subset = people(second?.id);
    expect(subset.size).toBeGreaterThan(0);
    expect(subset.size).toBeLessThan(everyone.size);
    for (const id of subset) expect(everyone.has(id)).toBe(true);
    expect(rows.production.some((p) => p.ensembleId === second?.id)).toBe(true);
    if (shape === 'children') {
      expect(rows.rsvp.every((r) => r.source === 'admin')).toBe(true);
      expect(rows.personGroup.some((g) => g.name === 'Family Contacts')).toBe(
        true,
      );
    }
  },
);

test('chapel services fall on Sundays and a partner choir has volunteers', () => {
  const chapel = generateOrg({ seed, shape: 'chapel' });
  const services = chapel.rows.event.filter(
    (e) => e.title === 'Sunday service',
  );
  expect(services.length).toBeGreaterThan(30);
  expect(
    services.every(
      (e) =>
        e.startsAt.toZonedDateTimeISO(chapel.shape.timeZone).dayOfWeek === 7,
    ),
  ).toBe(true);
  const { rows } = generateOrg({ seed, shape: 'partners' });
  const volunteers = rows.personGroup.find(
    (g) => g.name === 'Session Volunteers',
  );
  expect(
    rows.groupMembership.filter((m) => m.groupId === volunteers?.id),
  ).toHaveLength(10);
});
