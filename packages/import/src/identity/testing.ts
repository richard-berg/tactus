import { createRng, generateOrg } from '@tactus/synthetic';
import type { PersonCandidate } from './model.ts';

export function candidate(
  id: string,
  patch: Partial<PersonCandidate> = {},
): PersonCandidate {
  return {
    key: {
      sourceId: '01920000-0000-7000-8000-000000007f02',
      type: 'fake.person',
      id,
    },
    displayName: 'Ada Example',
    context: 'Synthetic roster',
    emails: [],
    precedence: 1,
    ...patch,
  };
}

export function population(size: number): PersonCandidate[] {
  const names = generateOrg({ seed: 'identity' }).rows.orgPerson;
  const rng = createRng('identity');
  const result: PersonCandidate[] = [];
  for (let n = 0; n < size; n++) {
    const id = String(n);
    const person = rng.pick(names);
    const givenName = person.givenName;
    const familyName = person.familyName ?? 'Example';
    const displayName = givenName + ' ' + familyName + id;
    const emails = ['singer' + id + '@example.test'];
    // Family addresses are shared between exclusive accounts. Each singer
    // also has a unique address on both season boards.
    const family = 'family' + String(Math.floor(n / 2)) + '@example.test';
    result.push(
      candidate('cg' + id, {
        displayName,
        exclusiveGroup: 'cg',
        emails: [...emails, family],
      }),
    );
    for (const season of ['past', 'current']) {
      result.push(
        candidate(season + id, {
          displayName:
            season === 'past'
              ? givenName + ' É. ' + familyName + id
              : displayName + 'x',
          emails,
          continuityGroup: 'monday',
          exclusiveGroup: season,
        }),
      );
    }
  }
  return result;
}
