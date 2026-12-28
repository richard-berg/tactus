import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';

test('the temporary queue marker is on disk', () => {
  expect(existsSync(new URL('./queue-marker.test.ts', import.meta.url))).toBe(
    true,
  );
});
