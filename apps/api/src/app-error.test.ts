// Target: apps/api/src/app-error.test.ts
// An AppError subclass thrown from a route (#104): the 500 response and the single log record carry
// neither its details nor its message, and errorName is the subclass's name.
import { AppError } from '@tactus/observability';
import { canary } from '@tactus/observability/testing';
import { expect, test } from 'vitest';
import { FIXED_INSTANT, setup } from './fixtures/app.ts';
import { ProblemSchema, problemTypeUri } from './problems.ts';

class FixtureAppError extends AppError<'fixture app error'> {}

test('an AppError subclass is a generic 500, logged once with errorName and no details', async () => {
  const privateNote = canary('private_note');
  const { app, logs } = setup();
  app.get('/api/v1/fixtures/throw-app-error', () => {
    throw new FixtureAppError('fixture app error', {
      details: {
        privateNote,
        orgPersonId: '01920000-0000-7000-8000-0000000000d1',
      },
      cause: Object.assign(new Error('inner'), { privateNote }),
    });
  });

  const res = await app.request('/api/v1/fixtures/throw-app-error');
  const text = await res.clone().text();
  expect(res.status).toBe(500);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  const body = ProblemSchema.parse(await res.json());
  expect(body.type).toBe(problemTypeUri('internal-error'));
  expect(text).not.toContain(privateNote);
  expect(text).not.toContain('fixture app error');

  expect(logs.records()).toEqual([
    {
      level: 'error',
      time: FIXED_INSTANT,
      msg: 'unhandled error',
      requestId: res.headers.get('x-request-id'),
      method: 'GET',
      route: '/api/v1/fixtures/throw-app-error',
      status: 500,
      errorName: 'FixtureAppError',
    },
  ]);
  expect(logs.text()).not.toContain(privateNote);
});
