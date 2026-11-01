import { describe, expect, test } from 'vitest';
import { mountFixtures, setup } from './fixtures/app.ts';
import {
  ProblemSchema,
  problemTypes,
  problemTypeUri,
  type ProblemSlug,
} from './problems.ts';

function fixtureApp() {
  const env = setup();
  mountFixtures(env.app);
  return env;
}

async function problemFor(kind: string) {
  const { app, logs } = fixtureApp();
  const res = await app.request(`/api/v1/fixtures/command-error/${kind}`);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  const body = ProblemSchema.parse(await res.json());
  expect(body.status).toBe(res.status);
  expect(body.instance).toBe(
    `urn:uuid:${String(res.headers.get('x-request-id'))}`,
  );
  return { res, body, logs };
}

describe('command errors (#28) map to problems', () => {
  test.each([
    [
      'time-travel',
      'time-travel-read-only',
      409,
      'Changes are refused while viewing the org as of another time.',
    ],
    ['forbidden', 'forbidden', 403, 'You do not have permission to do this.'],
    ['not-found', 'not-found', 404, undefined],
  ] as const)('%s is a %d %s', async (kind, slug, status, detail) => {
    const { body, logs } = await problemFor(kind);
    expect(body).toMatchObject({ type: problemTypeUri(slug), status });
    expect(body.detail).toBe(detail);
    expect(body).not.toHaveProperty('code');
    expect(body).not.toHaveProperty('details');
    expect(logs.text()).toBe('');
  });

  test('CommandInputError is a 422 validation-failed with pointers under /body', async () => {
    const { body } = await problemFor('input');
    expect(body.type).toBe(problemTypeUri('validation-failed'));
    expect(body.status).toBe(422);
    expect(body.errors).toEqual([
      { pointer: '/body/a/b', code: 'invalid_type', message: 'Invalid type' },
      {
        pointer: '/body/odd~1key~0name/0',
        code: 'too_big',
        message: 'Too big',
      },
    ]);
  });

  test('CommandRejected is a command-rejected with its code, details, and status', async () => {
    const { body } = await problemFor('rejected');
    expect(body).toMatchObject({
      type: problemTypeUri('command-rejected'),
      status: 409,
      detail: 'The change was refused.',
      code: 'group_cycle',
      details: { groupId: '0192f3a1-0000-7000-8000-0000000000aa' },
    });
    const unprocessable = await problemFor('rejected-422');
    expect(unprocessable.body).toMatchObject({
      status: 422,
      code: 'invalid_initial_state',
    });
    expect(unprocessable.body).not.toHaveProperty('details');
  });

  test('CommandConflictError is a 409 command-rejected with code conflict and no constraint', async () => {
    const { body, res } = await problemFor('conflict');
    expect(body).toMatchObject({
      type: problemTypeUri('command-rejected'),
      status: 409,
      code: 'conflict',
      detail: 'The change conflicts with existing data.',
    });
    expect(body).not.toHaveProperty('details');
    expect(JSON.stringify(body)).not.toContain('synthetic_parent');
    expect(res.status).toBe(409);
  });

  test.each(['without-event', 'misuse'])(
    '%s is a bug: a generic 500, logged with fixed fields',
    async (kind) => {
      const { body, logs } = await problemFor(kind);
      expect(body.type).toBe(problemTypeUri('internal-error'));
      expect(logs.records()).toMatchObject([
        { msg: 'unhandled error', status: 500 },
      ]);
    },
  );

  test('the new slugs are in problemTypes', () => {
    const slugs: ProblemSlug[] = [
      'forbidden',
      'command-rejected',
      'time-travel-read-only',
    ];
    expect(slugs.map((slug) => problemTypes[slug].status)).toEqual([
      403, 409, 409,
    ]);
  });
});
