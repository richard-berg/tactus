import { createApiClient } from '@tactus/api-client';
import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'vitest';
import { healthQuery, HealthError } from './health.ts';

const answer = (respond: () => Response) => {
  const api = createApiClient({
    baseUrl: 'http://tactus.test',
    fetch: () => Promise.resolve(respond()),
  });
  return new QueryClient().query(healthQuery(api));
};

const json = (status: number, body: unknown, type = 'application/json') =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': type },
  });

test('resolves when the API is up', async () => {
  await expect(answer(() => json(200, { status: 'ok' }))).resolves.toEqual({
    status: 'ok',
  });
});

test('a problem response keeps the problem', async () => {
  const problem = {
    type: 'https://jointactus.com/problems/internal-error',
    title: 'Internal error',
    status: 500,
    instance: 'urn:uuid:01920000-0000-7000-8000-000000000070',
  };
  await expect(
    answer(() => json(500, problem, 'application/problem+json')),
  ).rejects.toMatchObject({ problem });
});

test.each([
  ['an empty 500 from a proxy', () => new Response(null, { status: 500 })],
  ['an HTML 502', () => new Response('<html>', { status: 502 })],
  ['a JSON 500 that is no problem', () => json(500, { oops: true })],
  ['a 200 with another shape', () => json(200, { status: 'down' })],
  ['an empty 200', () => new Response(null, { status: 200 })],
])('%s is a failure without a problem', async (_name, respond) => {
  const error: unknown = await answer(respond).catch((err: unknown) => err);
  expect(error).toBeInstanceOf(HealthError);
  expect(error).toMatchObject({ problem: undefined });
});

test('a network failure rejects', async () => {
  await expect(
    answer(() => {
      throw new TypeError('offline');
    }),
  ).rejects.toThrow();
});

test('the query fails at once and still runs when the browser is offline', () => {
  const query = healthQuery(createApiClient({ baseUrl: 'http://tactus.test' }));
  expect(query.retry).toBe(false);
  expect(query.networkMode).toBe('always');
});
