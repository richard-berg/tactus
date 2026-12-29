import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import * as database from '@tactus/db';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { withNow } from '@tactus/test-db/fixtures';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../app.ts';
import { setupWithDb } from '../fixtures/app.ts';
import { captureAuthAudit, sessionCookieFor } from '../fixtures/auth.ts';
import { problemTypeUri } from '../problems.ts';
import { SessionInfoSchema } from './auth.ts';
import { creationOptions, requestOptions, summary } from './passkeys.ts';

const OPERATOR = '01920000-0000-7000-8000-000000007101';
const MEMBER = '01920000-0000-7000-8000-000000007102';
const origin = 'https://tactus.test';
const keys = '/api/v1/passkeys';
const options = keys + '/registration-options';
const login = '/api/v1/auth/passkey/options';
const verify = '/api/v1/auth/passkey/verify';
const ip = '203.0.113.7';

function sha256(value: string | Buffer) {
  return createHash('sha256').update(value).digest();
}

// A synthetic ES256 authenticator with a fixed COSE key layout.
function authenticator(idLength = 32) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const cose = Buffer.concat([
    Buffer.from('a5010203262001215820', 'hex'),
    Buffer.from(z.string().parse(x), 'base64url'),
    Buffer.from('225820', 'hex'),
    Buffer.from(z.string().parse(y), 'base64url'),
  ]);
  const credential = randomBytes(idLength);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(credential.byteLength);
  const id = credential.toString('base64url');
  const common = {
    id,
    rawId: id,
    type: 'public-key',
    clientExtensionResults: {},
  };
  const rp = sha256('tactus.test');
  function creation(
    challenge: string,
    kind:
      | 'none'
      | 'packed'
      | 'statement'
      | 'array'
      | 'trailing'
      | 'truncated' = 'none',
  ) {
    const client = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge, origin }),
    );
    const data = Buffer.concat([
      rp,
      Buffer.from([0x45, 0, 0, 0, 0]),
      Buffer.alloc(16),
      length,
      credential,
      cose,
    ]);
    const statement = new Map<string, number | Uint8Array>();
    if (kind === 'packed' || kind === 'statement') {
      statement.set('alg', -7);
      statement.set(
        'sig',
        sign('sha256', Buffer.concat([data, sha256(client)]), privateKey),
      );
    }
    const object = new Map<string, string | Uint8Array | typeof statement | []>(
      [
        ['fmt', kind === 'packed' ? 'packed' : 'none'],
        ['attStmt', kind === 'array' ? [] : statement],
        ['authData', data],
      ],
    );
    const bytes = Buffer.from(isoCBOR.encode(object));
    const attestation =
      kind === 'truncated'
        ? bytes.subarray(0, bytes.length - 1)
        : kind === 'trailing'
          ? Buffer.concat([bytes, Buffer.of(0)])
          : bytes;
    return {
      ...common,
      response: {
        clientDataJSON: client.toString('base64url'),
        attestationObject: attestation.toString('base64url'),
      },
    };
  }
  function assertion(challenge: string, source = origin, count = 1) {
    const client = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge, origin: source }),
    );
    const data = Buffer.concat([rp, Buffer.from([5, 0, 0, 0, count])]);
    const signature = sign(
      'sha256',
      Buffer.concat([data, sha256(client)]),
      privateKey,
    );
    return {
      ...common,
      response: {
        clientDataJSON: client.toString('base64url'),
        authenticatorData: data.toString('base64url'),
        signature: signature.toString('base64url'),
      },
    };
  }
  return { creation, assertion, id, publicKey: cose.toString('base64') };
}

function cookie(response: Response) {
  const cookies = response.headers.getSetCookie();
  expect(cookies).toHaveLength(1);
  const value = z.string().parse(cookies[0]);
  for (const attribute of ['HttpOnly', 'Secure', 'Path=/', 'SameSite=Lax'])
    expect(value).toContain(attribute);
  expect(value).not.toContain('Domain=');
  return z.string().parse(value.split(';')[0]);
}

async function setup(freshDb: FreshDb) {
  const db = await freshDb.migrator();
  await withNow(db, () =>
    db.query(
      `insert into person (id,given_name,family_name,login_email,hide_declined_events) values ($1,'Synthetic','Operator','operator@example.test',false),($2,'Synthetic','Member','member@example.test',false)`,
      [OPERATOR, MEMBER],
    ),
  );
  const f = setupWithDb(freshDb);
  const operator = await sessionCookieFor(f.app, OPERATOR);
  const member = await sessionCookieFor(f.app, MEMBER);
  const app = createApp({
    ...f.deps,
    logger: createLogger({
      clock: f.clock,
      policy: redactionPolicy([]),
      destination: f.logs.destination,
    }),
  });
  const device = authenticator();
  function request(path: string, token = '', body?: unknown, method = 'POST') {
    return app.request(
      path,
      {
        method,
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          ...(token ? { cookie: token } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      {
        incoming: { socket: { remoteAddress: ip } },
      },
    );
  }

  async function audit(
    response: Response,
    actor: string | null,
    writes: string[],
  ) {
    const result = await db.query(
      `select actor_kind,actor_id,table_name||'.'||op as action from global_audit_log where request_id=$1 and table_name<>'rate_limit_bucket' order by xact_seq`,
      [response.headers.get('X-Request-Id')],
    );
    expect(result.rows).toEqual(
      writes.map((action) => ({
        actor_kind: actor ? 'person' : 'anonymous',
        actor_id: actor,
        action,
      })),
    );
  }

  async function enroll() {
    const start = await request(options, member);
    expect(start.status).toBe(200);
    await audit(start, MEMBER, ['auth_verification.insert']);
    const creation = creationOptions.parse(await start.json());
    expect(creation.rp.id).toBe('tactus.test');
    const body = {
      response: device.creation(creation.challenge),
      name: 'Laptop',
    };
    const token = member + '; ' + cookie(start);
    const saved = await request(keys, token, body);
    expect(saved.status).toBe(201);
    await audit(saved, MEMBER, [
      'auth_verification.delete',
      'auth_passkey.insert',
    ]);
    const key = summary.parse(await saved.json());
    expect(key.name).toBe('Laptop');
    expect((await request(keys, token, body)).status).toBe(400);
    return { key, creation };
  }

  async function rejectRegistration(
    kind: string,
    invalid: (challenge: string) => ReturnType<typeof device.creation>,
  ) {
    const start = await request(options, member);
    const { challenge } = creationOptions.parse(await start.json());
    const token = member + '; ' + cookie(start);
    const rejected = await request(keys, token, {
      response: invalid(challenge),
    });
    expect(rejected.status, kind).toBe(400);
    expect(await rejected.json()).toMatchObject({
      type: problemTypeUri('passkey-failed'),
    });
    await audit(rejected, MEMBER, ['auth_verification.delete']);
    const retry = await request(keys, token, {
      response: device.creation(challenge),
    });
    expect(retry.status, kind).toBe(400);
    await audit(retry, MEMBER, []);
  }

  async function startLogin() {
    const start = await request(login, member);
    expect(start.status).toBe(200);
    const body: unknown = await start.json();
    expect(body).not.toHaveProperty('allowCredentials');
    const { challenge, rpId } = requestOptions.parse(body);
    expect(rpId).toBe('tactus.test');
    await audit(start, null, ['auth_verification.insert']);
    return { token: cookie(start), challenge };
  }
  return {
    ...f,
    db,
    member,
    operator,
    device,
    audit,
    request,
    enroll,
    rejectRegistration,
    startLogin,
  };
}

dbTest(
  'another account cannot list or delete a passkey, and the owner can still sign in and remove it',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const { key, creation } = await f.enroll();
    const rows = () =>
      f.db.query('select person_id,credential_id,counter from auth_passkey');
    expect((await rows()).rows).toEqual([
      { person_id: MEMBER, credential_id: f.device.id, counter: '0' },
    ]);
    const otherList = await f.request(keys, f.operator, undefined, 'GET');
    expect(otherList.status).toBe(200);
    expect(await otherList.json()).toEqual({ items: [] });

    const remove = (owner: string, id = key.id) =>
      f.request(keys + '/' + id, owner, undefined, 'DELETE');
    const denied = await remove(f.operator);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toMatchObject({
      type: problemTypeUri('not-found'),
    });
    await f.audit(denied, OPERATOR, []);
    expect((await rows()).rows).toEqual([
      { person_id: MEMBER, credential_id: f.device.id, counter: '0' },
    ]);
    expect(
      await (await f.request(keys, f.member, undefined, 'GET')).json(),
    ).toEqual({ items: [key] });
    const readAudit = await captureAuthAudit(f.db);
    const { token, challenge } = await f.startLogin();
    const assertion = f.device.assertion(challenge);
    const signed = await f.request(verify, token, { response: assertion });
    expect(signed.status).toBe(200);
    await f.audit(signed, null, [
      'auth_verification.delete',
      'auth_passkey.update',
      'auth_session.insert',
    ]);
    const audits = await readAudit();
    expect(
      audits.filter((row) => row.table_name === 'rate_limit_bucket'),
    ).toHaveLength(2);
    const buckets = await f.db.query('select * from rate_limit_bucket');
    for (const value of ['member@example.test', ip]) {
      expect(JSON.stringify([buckets.rows, audits])).not.toContain(value);
    }
    expect((await rows()).rows).toEqual([
      { person_id: MEMBER, credential_id: f.device.id, counter: '1' },
    ]);
    expect(cookie(signed)).toMatch(/^__Host-tactus_session=/);
    expect(signed.headers.get('Set-Cookie')).toContain('Max-Age=2592000');
    const session = SessionInfoSchema.parse(await signed.json());
    expect(session.person.id).toBe(MEMBER);
    expect(
      await (
        await f.request('/api/v1/session', cookie(signed), undefined, 'GET')
      ).json(),
    ).toEqual(session);
    const removed = await remove(f.member, key.id.toUpperCase());
    expect(removed.status).toBe(204);
    await f.audit(removed, MEMBER, ['auth_passkey.delete']);
    expect((await remove(f.member)).status).toBe(404);
    expect((await rows()).rows).toHaveLength(0);
    expect(f.logs.records().length).toBeGreaterThan(0);
    for (const value of [
      creation.challenge,
      challenge,
      f.device.id,
      f.device.publicKey,
      assertion.response.signature,
      'Laptop',
    ])
      expect(f.logs.text()).not.toContain(value);
  },
);

dbTest(
  'unknown credential, tampered signature, wrong origin, stale counter and replay return the same problem',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.enroll();
    async function failure(
      token: string,
      response: ReturnType<typeof f.device.assertion>,
    ) {
      const result = await f.request(verify, token, { response });
      expect(result.status).toBe(400);
      expect(result.headers.has('Set-Cookie')).toBe(false);
      expect(await result.json()).toEqual({
        status: 400,
        title: 'Passkey sign-in failed',
        type: problemTypeUri('passkey-failed'),
        instance: 'urn:uuid:' + String(result.headers.get('X-Request-Id')),
      });
    }
    for (const kind of ['unknown', 'signature', 'origin']) {
      const { token, challenge } = await f.startLogin();
      const assertion = f.device.assertion(
        challenge,
        kind === 'origin' ? 'https://wrong.test' : origin,
      );
      if (kind === 'unknown')
        assertion.id = assertion.rawId = randomBytes(32).toString('base64url');
      if (kind === 'signature')
        assertion.response.signature = randomBytes(72).toString('base64url');
      await failure(token, assertion);
      await failure(token, f.device.assertion(challenge));
    }
    const { token, challenge } = await f.startLogin();
    const response = f.device.assertion(challenge);
    const result = await f.request(verify, token, { response });
    expect(result.status).toBe(200);
    await failure(token, response);
    const other = await f.startLogin();
    await failure(other.token, f.device.assertion(other.challenge));
  },
);

dbTest(
  'passkey endpoints enforce authentication, CSRF, response shapes and the 16 KiB limit',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    expect((await f.request(options)).status).toBe(401);
    expect((await f.request(keys, '', undefined, 'GET')).status).toBe(401);
    expect((await f.request(keys, f.member, { response: {} })).status).toBe(
      422,
    );
    expect((await f.request(verify, '', { response: {} })).status).toBe(422);
    for (const path of [keys, verify]) {
      expect(
        (await f.request(path, f.member, { response: 'x'.repeat(16384) }))
          .status,
      ).toBe(413);
      expect(
        (
          await f.app.request(path, {
            method: 'POST',
            headers: { cookie: f.member },
          })
        ).status,
      ).toBe(403);
    }
  },
);

dbTest(
  'a challenge is bound to its person and a credential cannot be reassigned',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.enroll();

    async function register(
      owner: string,
      device: ReturnType<typeof authenticator>,
    ) {
      const start = await f.request(options, f.operator);
      expect(start.status).toBe(200);
      const { challenge, excludeCredentials } = creationOptions.parse(
        await start.json(),
      );
      expect(excludeCredentials).toEqual([]);
      return f.request(keys, owner + '; ' + cookie(start), {
        response: device.creation(challenge),
      });
    }
    // A previously unused credential must fail on account mismatch alone.
    const mismatch = await register(f.member, authenticator());
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toMatchObject({
      type: problemTypeUri('passkey-failed'),
    });
    await f.audit(mismatch, MEMBER, ['auth_verification.delete']);

    // A fresh challenge for the operator still cannot transfer the member's key.
    const duplicate = await register(f.operator, f.device);
    expect(duplicate.status).toBe(400);
    expect(await duplicate.json()).toMatchObject({
      type: problemTypeUri('passkey-failed'),
    });
    expect(
      (await f.db.query('select person_id,credential_id from auth_passkey'))
        .rows,
    ).toEqual([{ person_id: MEMBER, credential_id: f.device.id }]);
  },
);

dbTest(
  'registration rejects other formats and malformed attestation offline, consuming each challenge once',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected registration network request'));
    try {
      for (const kind of [
        'packed',
        'statement',
        'array',
        'truncated',
        'trailing',
      ] as const) {
        await f.rejectRegistration(kind, (challenge) =>
          f.device.creation(challenge, kind),
        );
      }
      expect((await f.db.query('select id from auth_passkey')).rows).toEqual(
        [],
      );
      await f.enroll();
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  },
);

dbTest(
  'registration consumes the challenge if the attested ID is empty, oversized or inconsistent with either external ID',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const other = randomBytes(32).toString('base64url');
    for (const [kind, device, overrides] of [
      ['empty', authenticator(0), { id: other, rawId: other }],
      ['oversized', authenticator(1024), {}],
      ['both', f.device, { id: other, rawId: other }],
      ['id', f.device, { id: other }],
      ['rawId', f.device, { rawId: other }],
    ] as const) {
      await f.rejectRegistration(kind, (challenge) => ({
        ...device.creation(challenge),
        ...overrides,
      }));
    }
    expect((await f.db.query('select id from auth_passkey')).rows).toEqual([]);

    const longest = authenticator(1023);
    const start = await f.request(options, f.member);
    const { challenge } = creationOptions.parse(await start.json());
    const saved = await f.request(keys, f.member + '; ' + cookie(start), {
      response: longest.creation(challenge),
    });
    expect(saved.status).toBe(201);
    expect(
      (await f.db.query('select credential_id from auth_passkey')).rows,
    ).toEqual([{ credential_id: longest.id }]);
  },
);

dbTest(
  'all passkey account operations return 401 if the session is revoked after the initial lookup',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const { key } = await f.enroll();
    const start = await f.request(options, f.member);
    const { challenge } = creationOptions.parse(await start.json());
    const registration = { response: authenticator().creation(challenge) };
    const realStore = database.authStore;
    for (const request of [
      (session: string) => f.request(options, session),
      (session: string) =>
        f.request(keys, session + '; ' + cookie(start), registration),
      (session: string) => f.request(keys, session, undefined, 'GET'),
      (session: string) =>
        f.request(keys + '/' + key.id, session, undefined, 'DELETE'),
    ]) {
      const session = await sessionCookieFor(f.app, MEMBER);
      // Revoke on another connection while Hono holds its valid snapshot.
      const hook = vi
        .spyOn(database, 'authStore')
        .mockImplementationOnce((rows) => {
          const store = realStore(rows);
          return {
            ...store,
            async session(token) {
              const snapshot = await store.session(token);
              if (!snapshot) throw new Error('Expected a valid session');
              await withNow(f.db, () =>
                f.db.query('delete from auth_session where id=$1', [
                  snapshot.session.id,
                ]),
              );
              return snapshot;
            },
          };
        });
      try {
        const result = await request(session);
        expect(result.status).toBe(401);
        expect(await result.json()).toMatchObject({
          type: problemTypeUri('unauthenticated'),
        });
        await f.audit(result, MEMBER, []);
      } finally {
        hook.mockRestore();
      }
    }
    const list = await f.request(keys, f.member, undefined, 'GET');
    expect(await list.json()).toEqual({ items: [key] });
  },
);

dbTest(
  'omitted and empty transports stay null and allow another registration for the same account',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.enroll();
    const second = authenticator();
    const start = await f.request(options, f.member);
    expect(start.status).toBe(200);
    const { challenge, excludeCredentials } = creationOptions.parse(
      await start.json(),
    );
    expect(excludeCredentials).toEqual([
      { type: 'public-key', id: f.device.id },
    ]);
    const creation = second.creation(challenge);
    const saved = await f.request(keys, f.member + '; ' + cookie(start), {
      response: {
        ...creation,
        response: { ...creation.response, transports: [] },
      },
    });
    expect(saved.status).toBe(201);
    expect(
      (
        await f.db.query(
          'select transports from auth_passkey where person_id=$1',
          [MEMBER],
        )
      ).rows,
    ).toEqual([{ transports: null }, { transports: null }]);
    const next = await f.request(options, f.member);
    expect(next.status).toBe(200);
    expect(
      creationOptions.parse(await next.json()).excludeCredentials,
    ).toHaveLength(2);
  },
);

dbTest(
  'concurrent sign-in cannot reuse an assertion or a challenge',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    await f.enroll();
    const { token, challenge } = await f.startLogin();
    const body = { response: f.device.assertion(challenge) };
    const attempts = await Promise.all([
      f.request(verify, token, body),
      f.request(verify, token, body),
    ]);
    expect(attempts.map((result) => result.status).sort()).toEqual([200, 400]);
    expect(
      attempts.filter((result) => result.headers.has('Set-Cookie')),
    ).toHaveLength(1);
  },
);

dbTest(
  'anonymous sign-in options and verification have separate IP budgets',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    for (let i = 0; i < 30; i++) {
      expect((await f.request(login)).status).toBe(200);
    }
    const denied = await f.request(login);
    expect(denied.status).toBe(429);
    expect(denied.headers.get('RateLimit-Policy')).toContain(
      'start-passkey-sign-in-ip',
    );
    const body = { response: f.device.assertion('synthetic') };
    for (let i = 0; i < 30; i++) {
      expect((await f.request(verify, '', body)).status).toBe(400);
    }
    const final = await f.request(verify, '', body);
    expect(final.status).toBe(429);
    expect(final.headers.get('RateLimit-Policy')).toContain(
      'finish-passkey-sign-in-ip',
    );
  },
);

dbTest(
  'registration needs a recent session and accepts a missing label',
  async ({ freshDb }) => {
    const f = await setup(freshDb);
    const start = await f.request(options, f.member);
    const { challenge } = creationOptions.parse(await start.json());
    const token = f.member + '; ' + cookie(start);
    const response = f.device.creation(challenge);
    expect(
      (await f.request(keys, token, { response, name: 'x'.repeat(61) })).status,
    ).toBe(422);
    const saved = await f.request(keys, token, { response });
    expect(saved.status).toBe(201);
    expect(summary.parse(await saved.json()).name).toBeNull();
    await withNow(f.db, () =>
      f.db.query(
        "update auth_session set created_at=created_at-interval '2 days' where person_id=$1",
        [MEMBER],
      ),
    );
    expect((await f.request(options, f.member)).status).toBe(401);
    expect((await f.request(keys, f.member, undefined, 'GET')).status).toBe(
      200,
    );
  },
);
