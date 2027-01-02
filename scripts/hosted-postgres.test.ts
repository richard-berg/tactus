// Reproduce docs/research/hosted-postgres.md with integer thousandths of USD.
// Synthetic reservations, never a rate feed or an authorization to provision.
import { expect, test } from 'vitest';

const reserved = {
  staging: 1000,
  production: 2000,
  previewsAndPins: 500,
  recovery: 500,
  objects: 250,
  images: 250,
  transfer: 250,
  mailAndSecrets: 250,
  monitoring: 1000,
};
const other = Object.values(reserved).reduce((sum, value) => sum + value, 0);
const paidStorage = 350 + 200; // one GB-month each of data and restore history

test.each([
  ['Free within quotas', 0, 6000, true],
  ['Launch', 20 * 106 + paidStorage, 8670, true],
  ['Scale', 20 * 222 + paidStorage, 10990, false],
  ['Scale with fewer wakes', 14 * 222 + paidStorage, 9658, true],
  ['Supabase Pro floor', 25000, 31000, false],
] as const)('%s combined before credits', (_, database, expected, fits) => {
  expect(other + database).toBe(expected);
  expect(other + database <= 10000).toBe(fits);
});

test('Cloud Run caps alone leave no room for essential controls', () => {
  expect(3000 + 7000 + reserved.recovery + reserved.monitoring).toBeGreaterThan(
    10000,
  );
});
