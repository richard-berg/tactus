import { expect, test } from 'vitest';
import { createRng } from './random.ts';

test.each([0, 2, 3, 100])(
  'Rng.sample draws without replacement and preserves input order for count %i',
  (count) => {
    const original = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const items = Object.freeze([...original]);
    const sample = createRng('sample-objects').sample(items, count);

    expect(sample).toHaveLength(Math.min(count, original.length));
    expect(new Set(sample).size).toBe(sample.length);
    for (const item of sample) expect(original).toContain(item);
    if (count >= original.length) {
      for (const item of original) expect(sample).toContain(item);
    }

    expect(items).toEqual(original);
    expect(createRng('sample-objects').sample(items, count)).toEqual(sample);
  },
);

test('Rng.sample returns no items from an empty population', () => {
  expect(createRng('sample-objects').sample(Object.freeze([]), 100)).toEqual(
    [],
  );
});
