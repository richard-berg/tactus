import { createApiClient } from '@tactus/api-client';
import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'vitest';
import { AccessDenied } from '../org/queries.ts';
import { personQuery } from './queries.ts';

function profileWithStatus(status: number) {
  const api = createApiClient({
    baseUrl: 'http://tactus.test',
    fetch: () => Promise.resolve(Response.json({ status }, { status })),
  });
  return new QueryClient().query(
    personQuery(
      api,
      '01920000-0000-7000-8000-000000000734',
      '01920000-0000-7000-8000-000000000735',
      false,
    ),
  );
}

test('a visible out-of-scope profile triggers the shell forbidden page, a missing profile triggers not found', async () => {
  await expect(profileWithStatus(403)).rejects.toBeInstanceOf(AccessDenied);
  await expect(profileWithStatus(404)).resolves.toBeNull();
});
