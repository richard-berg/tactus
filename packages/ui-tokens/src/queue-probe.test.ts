import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';

test('the queue probe stays separate from the temporary marker', () => {
  expect(existsSync(new URL('./queue-marker.test.ts', import.meta.url))).toBe(
    false,
  );
});
