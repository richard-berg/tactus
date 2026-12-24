import { Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import { generateOrg } from './generate.ts';
import { createRng, seededUuidv7 } from './random.ts';

test('seededUuidv7 preserves the seeded sequence at both 48-bit endpoints', () => {
  const rng = createRng('uuid-range');
  expect(seededUuidv7(rng, 0)).toBe('00000000-0000-7f8c-88a6-ceee4afe5e12');
  expect(seededUuidv7(rng, 2 ** 48 - 1)).toBe(
    'ffffffff-ffff-70a7-9def-ef08a0bac259',
  );
});

test.each([-1, 2 ** 48, 0.5, 1.25, NaN, Infinity, -Infinity])(
  'seededUuidv7 rejects %s ms without advancing the random stream',
  (ms) => {
    const rng = createRng('uuid-range');
    expect(() => seededUuidv7(rng, ms)).toThrow(RangeError);
    expect(rng.next()).toBe(createRng('uuid-range').next());
  },
);

test.each([-1, 2 ** 48])(
  'generateOrg rejects an anchor at %s ms with the UUIDv7 range error',
  (ms) => {
    const anchor = Temporal.Instant.fromEpochMilliseconds(ms);
    expect(() => generateOrg({ seed: 'uuid-range', anchor })).toThrow(
      new RangeError(
        'seededUuidv7(): milliseconds must be an unsigned 48-bit integer',
      ),
    );
  },
);
