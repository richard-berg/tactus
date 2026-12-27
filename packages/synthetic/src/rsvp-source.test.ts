import { expect, test } from 'vitest';
import { generateOrg } from './generate.ts';
import { PRESETS } from './shape.ts';
import { validateSyntheticOrg } from './validate.ts';

test.each(['tiny', 'reference'] as const)(
  'self replies require accounts in %s',
  (preset) => {
    const shape = PRESETS[preset];
    let linked = 0;
    let admin = 0;
    let unlinked = 0;
    for (let i = 0; i < 10; i++) {
      const org = generateOrg({ seed: 'rsvp-' + String(i), shape });
      const people = new Map(org.rows.orgPerson.map((p) => [p.id, p.personId]));
      for (const reply of org.rows.rsvp) {
        const person = people.get(reply.orgPersonId);
        if (person === undefined) throw new Error('missing synthetic person');
        if (person === null) {
          unlinked++;
          expect(reply.source).toBe('admin');
        } else {
          linked++;
          if (reply.source === 'admin') admin++;
        }
      }
    }
    expect(unlinked).toBeGreaterThan(0);
    expect(linked).toBeGreaterThan(0);
    const share = shape.rsvp.adminShare;
    expect(Math.abs(admin / linked - share)).toBeLessThan(
      5 * Math.sqrt((share * (1 - share)) / linked),
    );
  },
  60_000,
);

test('a self reply without an account reports the RSVP id', () => {
  const org = generateOrg({ seed: 'rsvp-broken' });
  const reply = org.rows.rsvp[0];
  if (!reply) throw new Error('missing synthetic reply');
  Object.assign(reply, { orgPersonId: org.handles.unlinked, source: 'self' });
  expect(validateSyntheticOrg(org)).toContain(
    'rsvpSelfLinked: rsvp ' + reply.id,
  );
});
