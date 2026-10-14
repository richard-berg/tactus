import { expect, test } from 'vitest';
import { DOCKER_REQUIRED, startPostgres } from './global-setup.ts';

test('a missing container runtime fails with a hint to start Docker', async () => {
  const cause = new Error(
    'Could not find a working container runtime strategy',
  );
  const error: unknown = await startPostgres(() => Promise.reject(cause)).catch(
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe(DOCKER_REQUIRED);
  expect((error as Error).cause).toBe(cause);
});

test('other startup errors pass through unchanged', async () => {
  const cause = new Error('manifest unknown');
  await expect(startPostgres(() => Promise.reject(cause))).rejects.toBe(cause);
});
