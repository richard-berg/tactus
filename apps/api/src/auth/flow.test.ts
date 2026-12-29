import { createHmac, hkdfSync } from 'node:crypto';
import { Temporal } from '@tactus/clock';
import * as database from '@tactus/db';
import { encodeInstant, uuidv7 } from '@tactus/db';
import { MailSendError } from '@tactus/mail';
import { createRecordingMailProvider, decodeMime } from '@tactus/mail/testing';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { canary, expectNoCanaries } from '@tactus/observability/testing';
import { dbTest, type FreshDb } from '@tactus/test-db';
import { SYNTHETIC_NOW, withNow } from '@tactus/test-db/fixtures';
import type { Client } from 'pg';
import { afterEach, expect, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../app.ts';
import { jsonPost, setupWithDb } from '../fixtures/app.ts';
import { PROBLEM_CONTENT_TYPE, problemTypeUri } from '../problems.ts';
import { SessionInfoSchema } from './auth.ts';
import { requirePerson } from './middleware.ts';
import { captureAuthAudit, sessionCookieFor } from '../fixtures/auth.ts';

const OPERATOR = '01920000-0000-7000-8000-000000007101';
const MEMBER = '01920000-0000-7000-8000-000000007102';
const CONTACT_ONLY = '01920000-0000-7000-8000-000000007103';
const LOGIN = 'operator@example.test';
const OTHER = 'member@example.test';
const CONTACT = 'contact@example.test';
const UNKNOWN = 'stranger@example.test';
const CLIENT_IP = '203.0.113.7';
const CODE = '/api/v1/auth/email-code';
const SESSION = '/api/v1/session';
const MAX_AGE = 30 * 86_400;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function wrong(code: string) {
  return code === '000000' ? '111111' : '000000';
}

function storedIdentifier(secret: string) {
  const key = hkdfSync('sha256', secret, '', 'tactus sign-in otp', 32);
  return 'sign-in-otp:' + createHmac('sha256', key).update(LOGIN).digest('hex');
}

function fixedId(value: unknown) {
  const id = z.uuidv7().parse(value);
  expect(Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16)).toBe(
    SYNTHETIC_NOW.epochMilliseconds,
  );
  return id;
}

function requestId(response: Response) {
  return fixedId(response.headers.get('X-Request-Id'));
}

function publicHeaders(response: Response) {
  const headers = new Headers(response.headers);
  headers.delete('X-Request-Id');
  return Object.fromEntries(headers);
}

async function problem(
  response: Response,
  slug: 'invalid-code' | 'unauthenticated',
) {
  const invalid = slug === 'invalid-code';
  const status = invalid ? 400 : 401;
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
  expect(await response.text()).toBe(
    JSON.stringify({
      type: problemTypeUri(slug),
      title: invalid ? 'Invalid code' : 'Unauthenticated',
      status,
      ...(invalid
        ? { detail: 'The code is wrong or has expired. Request a new code.' }
        : {}),
      instance: `urn:uuid:${requestId(response)}`,
    }),
  );
  return publicHeaders(response);
}

function cookieFor(response: Response, secure = true, clearing = false) {
  const name = secure ? '__Host-tactus_session' : 'tactus_session';
  const cookies = response.headers.getSetCookie();
  expect(cookies).toHaveLength(1);
  const [pair, ...attributes] = z.string().parse(cookies[0]).split(/;\s*/);
  if (!pair || !pair.startsWith(`${name}=`)) {
    throw new Error('missing session cookie');
  }

  expect(attributes).toContain('Path=/');
  expect(attributes).toContain(`Max-Age=${String(clearing ? 0 : MAX_AGE)}`);
  expect(attributes.includes('Secure')).toBe(secure);
  expect(attributes.some((value) => /^domain=/i.test(value))).toBe(false);

  if (!clearing) {
    expect(attributes).toContain('HttpOnly');
    expect(attributes).toContain('SameSite=Lax');
    expect(pair.length).toBeGreaterThan(name.length + 1);
  }
  return pair;
}

async function fixture(
  freshDb: FreshDb,
  mode: 'https' | 'localhost' | 'logs' | 'mail-failure' = 'https',
) {
  const db = await freshDb.migrator();
  await withNow(db, () =>
    db.query(
      `insert into person
         (id, given_name, family_name, login_email, email, hide_declined_events)
       values
         ($1, 'Synthetic', 'Operator', $2, $3, false),
         ($4, 'Synthetic', 'Member', $5, null, false),
         ($6, 'Synthetic', 'Contact', null, $7, false)`,
      [
        OPERATOR,
        LOGIN,
        CONTACT,
        MEMBER,
        OTHER,
        CONTACT_ONLY,
        'only@example.test',
      ],
    ),
  );

  vi.useFakeTimers({
    toFake: ['Date'],
    now: SYNTHETIC_NOW.epochMilliseconds,
  });

  const f = setupWithDb(
    freshDb,
    mode === 'mail-failure'
      ? createRecordingMailProvider({ fail: new MailSendError('unavailable') })
      : undefined,
  );
  const app =
    mode === 'logs'
      ? createApp({
          ...f.deps,
          logger: createLogger({
            clock: f.clock,
            policy: redactionPolicy([]),
            destination: f.logs.destination,
          }),
        })
      : mode === 'localhost'
        ? createApp({ ...f.deps, appOrigin: 'http://localhost' })
        : f.app;

  const env = { incoming: { socket: { remoteAddress: CLIENT_IP } } };
  const requestCode = (email: string) =>
    app.request(jsonPost(CODE, { email }), undefined, env);

  const verify = (code: string, email = LOGIN) =>
    app.request(jsonPost(`${CODE}/verify`, { email, code }), undefined, env);

  const session = (cookie?: string, method = 'GET') =>
    app.request(SESSION, {
      method,
      headers: cookie ? { cookie, 'Sec-Fetch-Site': 'same-origin' } : {},
    });

  async function issue(email = LOGIN) {
    const count = f.mail.sent.length;
    const response = await requestCode(email);
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
    expect(f.mail.sent).toHaveLength(count + 1);

    const message = f.mail.sent[count];
    if (!message) throw new Error('missing code email');

    const mime = await decodeMime(message.raw);
    const code = z
      .string()
      .regex(/^\d{6}$/)
      .parse(mime.text.match(/\b\d{6}\b/)?.[0]);
    return { code, response, message, mime };
  }

  async function signIn(code: string, email = LOGIN) {
    const response = await verify(code, email);
    expect(response.status).toBe(200);
    const info = SessionInfoSchema.parse(await response.json());
    fixedId(info.session.id);
    const cookie = cookieFor(response, mode !== 'localhost');
    return { response, info, cookie };
  }

  let failureHeaders: Record<string, string> | undefined;

  async function invalid(code: string, email = LOGIN) {
    const response = await verify(code, email);
    const headers = await problem(response, 'invalid-code');
    expect(response.headers.has('set-cookie')).toBe(false);
    failureHeaders ??= headers;
    expect(headers).toEqual(failureHeaders);
    return response;
  }

  return {
    ...f,
    app,
    db,
    requestCode,
    verify,
    session,
    issue,
    signIn,
    invalid,
  };
}

async function access(db: Client, id: string) {
  const { rows } = await db.query<{
    verified: boolean;
    links: string[];
    sessions: string[];
  }>(
    `select email_verified as verified,
       array(select id from auth_account where person_id = $1 order by id) as links,
       array(select id from auth_session where person_id = $1 order by id) as sessions
     from person where id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) throw new Error('missing synthetic person');
  return row;
}

async function seedAccess(
  f: Awaited<ReturnType<typeof fixture>>,
  personId: string,
) {
  const link = uuidv7(f.clock);
  const session = uuidv7(f.clock);
  const now = encodeInstant(SYNTHETIC_NOW);

  await withNow(f.db, async () => {
    await f.db.query(
      `insert into auth_account
         (id, person_id, provider_id, account_id, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $5)`,
      [link, personId, 'synthetic', link, now],
    );
    await f.db.query(
      `insert into auth_session
         (id, person_id, token, expires_at, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $5)`,
      [
        session,
        personId,
        canary('prior-session'),
        encodeInstant(SYNTHETIC_NOW.add({ hours: 24 })),
        now,
      ],
    );
  });
  return { link, session };
}

async function audit(
  db: Client,
  response: Response,
  personId: string | null = null,
) {
  const { rows } = await db.query<{
    table_name: string;
    row_id: string;
    op: string;
    actor_kind: string;
    actor_id: string | null;
    correct_time: boolean;
    xact_id: string;
    changed_columns: string[] | null;
  }>(
    `select table_name, row_id, op, actor_kind, actor_id, xact_id,
            changed_columns, recorded_at = $2::timestamptz as correct_time
     from global_audit_log where request_id = $1
       and table_name <> 'rate_limit_bucket' order by xact_seq`,
    [requestId(response), encodeInstant(SYNTHETIC_NOW)],
  );

  expect(rows.length).toBeGreaterThan(0);
  expect(new Set(rows.map((row) => row.xact_id)).size).toBe(1);
  for (const row of rows) {
    expect(row.actor_kind).toBe(personId === null ? 'anonymous' : 'person');
    expect(row.actor_id).toBe(personId);
    expect(row.correct_time).toBe(true);
    if (row.op === 'insert') fixedId(row.row_id);
  }
  return rows;
}

dbTest(
  'a normalized login receives one platform email with a hashed six-digit code',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { code, message, mime, response } = await f.issue(
      '  Operator@Example.TEST ',
    );

    expect(message.mail).toMatchObject({
      origin: { kind: 'platform', purpose: 'auth' },
      stream: 'transactional',
      from: f.deps.auth.mailFrom,
      to: [{ address: LOGIN }],
      headers: { 'Auto-Submitted': 'auto-generated' },
    });
    expect(mime.headers['auto-submitted']).toBe('auto-generated');
    expect(mime.headers.subject).toBe('Your Tactus sign-in code');
    expect(mime.text).toContain(`Your sign-in code is ${code}.`);
    expect(mime.text).toContain('It expires in 10 minutes.');
    expect(mime.html).toContain(code);

    const { rows } = await f.db.query<{ id: string; value: string }>(
      'select id, value from auth_verification where identifier = $1',
      [storedIdentifier(f.deps.auth.secret)],
    );
    expect(rows).toHaveLength(1);
    const id = fixedId(rows[0]?.id);
    const value = z.string().parse(rows[0]?.value);
    expect(value).not.toContain(code);
    expect(value).toMatch(/^[^:]+:0$/);
    expect(await audit(f.db, response)).toMatchObject([
      { table_name: 'auth_verification', op: 'insert', row_id: id },
    ]);
  },
);

dbTest(
  'unknown and contact-only addresses neither enumerate nor provision people',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const known = await f.issue();
    const headers = publicHeaders(known.response);

    for (const email of [UNKNOWN, CONTACT, 'only@example.test']) {
      const response = await f.requestCode(email);
      expect(response.status).toBe(202);
      expect(publicHeaders(response)).toEqual(headers);
      expect(await response.text()).toBe('');
      await f.invalid(known.code, email);
    }

    expect(f.mail.sent).toHaveLength(1);
    const { rows } = await f.db.query<{
      id: string;
      login_email: string | null;
    }>('select id, login_email from person order by id');
    expect(rows).toEqual([
      { id: OPERATOR, login_email: LOGIN },
      { id: MEMBER, login_email: OTHER },
      { id: CONTACT_ONLY, login_email: null },
    ]);
    await f.signIn(known.code);
  },
);

dbTest(
  'a mail delivery failure still returns an empty 202',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, 'mail-failure');
    const send = vi.spyOn(f.mail, 'send');
    const response = await f.requestCode(LOGIN);
    expect(response.status).toBe(202);
    expect(await response.text()).toBe('');
    expect(send).toHaveBeenCalledTimes(1);
    expect(f.mail.sent).toHaveLength(0);
  },
);

dbTest(
  'four wrong attempts commit and the correct fifth attempt succeeds',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { code } = await f.issue();

    for (let attempt = 1; attempt <= 4; attempt++) {
      await f.invalid(wrong(code));
      const { rows } = await f.db.query<{ attempts: string }>(
        `select split_part(value, ':', 2) as attempts
       from auth_verification where identifier = $1`,
        [storedIdentifier(f.deps.auth.secret)],
      );
      expect(rows).toEqual([{ attempts: String(attempt) }]);
    }

    const { info } = await f.signIn(code);
    expect(info.person.id).toBe(OPERATOR);
  },
);

dbTest(
  'five wrong attempts lock the code until a new one is issued',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { code } = await f.issue();

    for (let attempt = 0; attempt < 5; attempt++) {
      await f.invalid(wrong(code));
    }
    await f.invalid(code);
    await f.invalid(code);
    expect(await access(f.db, OPERATOR)).toEqual({
      verified: false,
      links: [],
      sessions: [],
    });

    await f.signIn((await f.issue()).code);
  },
);

dbTest(
  'wrong, unknown, cross-address, expired and used codes return identical problems',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const first = await f.issue();
    await f.invalid(wrong(first.code));
    await f.invalid(first.code, UNKNOWN);
    await f.invalid(first.code, OTHER);

    vi.setSystemTime(SYNTHETIC_NOW.add({ seconds: 601 }).epochMilliseconds);
    await f.invalid(first.code);
    expect((await access(f.db, OPERATOR)).sessions).toEqual([]);

    const next = await f.issue();
    await f.signIn(next.code);
    await f.invalid(next.code);
    expect((await access(f.db, OPERATOR)).sessions).toHaveLength(1);
  },
);

dbTest('resending invalidates the previous code', async ({ freshDb }) => {
  const f = await fixture(freshDb);
  const first = await f.issue();
  let next = await f.issue();

  // Independently generated six-digit codes can coincide.
  for (let i = 0; i < 3 && next.code === first.code; i++) {
    next = await f.issue();
  }
  expect(next.code).not.toBe(first.code);
  await f.invalid(first.code);
  await f.signIn(next.code);
});

dbTest(
  'first verification without links issues an audited session and resolves the actor',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const path = '/api/v1/fixtures/actor';
    f.app.get(path, (c) => requirePerson(c) ?? c.json(c.var.ctx.actor));

    const readAudit = await captureAuthAudit(f.db);
    const { code } = await f.issue();
    const { response, info, cookie } = await f.signIn(code);
    const audits = await readAudit();
    const buckets = await f.db.query('select * from rate_limit_bucket');
    for (const value of [LOGIN, CONTACT, CLIENT_IP]) {
      expect(JSON.stringify([buckets.rows, audits])).not.toContain(value);
    }

    expect(info.person).toEqual({
      id: OPERATOR,
      email: LOGIN,
      displayName: 'Synthetic Operator',
      locale: null,
      timeZone: null,
    });
    expect(
      Temporal.Instant.from(info.session.expiresAt).epochMilliseconds,
    ).toBe(SYNTHETIC_NOW.epochMilliseconds + MAX_AGE * 1000);
    expect(await access(f.db, OPERATOR)).toEqual({
      verified: true,
      links: [],
      sessions: [info.session.id],
    });

    const writes = await audit(f.db, response);
    expect(writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table_name: 'auth_verification',
          op: 'delete',
        }),
        expect.objectContaining({
          table_name: 'person',
          row_id: OPERATOR,
          op: 'update',
          changed_columns: ['email_verified'],
        }),
        expect.objectContaining({
          table_name: 'auth_session',
          row_id: info.session.id,
          op: 'insert',
        }),
      ]),
    );

    const current = await f.session(cookie);
    expect(current.status).toBe(200);
    expect(await current.json()).toEqual(info);

    const actor = await f.app.request(path, { headers: { cookie } });
    expect(actor.status).toBe(200);
    expect(await actor.json()).toEqual({
      kind: 'person',
      personId: OPERATOR,
      sessionId: info.session.id,
    });
    await problem(await f.app.request(path), 'unauthenticated');
  },
);

dbTest(
  'localhost issues and clears the unprefixed cookie without Secure',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, 'localhost');
    const { cookie } = await f.signIn((await f.issue()).code);
    expect((await f.session(cookie)).status).toBe(200);
    const response = await f.session(cookie, 'DELETE');
    expect(response.status).toBe(204);
    cookieFor(response, false, true);
  },
);

dbTest(
  'missing, malformed, tampered and expired sessions are anonymous',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { cookie } = await f.signIn((await f.issue()).code);
    const separator = cookie.lastIndexOf('.');
    expect(separator).toBeGreaterThan(cookie.indexOf('='));
    const signature = cookie.slice(separator + 1);
    const tampered =
      cookie.slice(0, separator + 1) +
      (signature.startsWith('A') ? 'B' : 'A') +
      signature.slice(1);

    for (const input of [
      undefined,
      '__Host-tactus_session=invalid',
      tampered,
    ]) {
      await problem(await f.session(input), 'unauthenticated');
    }
    expect((await f.session(cookie)).status).toBe(200);

    vi.setSystemTime(
      SYNTHETIC_NOW.add({ seconds: MAX_AGE + 1 }).epochMilliseconds,
    );
    await problem(await f.session(cookie), 'unauthenticated');
  },
);

dbTest(
  'sign-out deletes the session as its person, clears the cookie and is idempotent',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { info, cookie } = await f.signIn((await f.issue()).code);
    const response = await f.session(cookie, 'DELETE');
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    cookieFor(response, true, true);

    expect((await access(f.db, OPERATOR)).sessions).toEqual([]);
    expect(await audit(f.db, response, OPERATOR)).toMatchObject([
      { table_name: 'auth_session', row_id: info.session.id, op: 'delete' },
    ]);

    await problem(await f.session(cookie), 'unauthenticated');
    const anonymous = await f.session(undefined, 'DELETE');
    expect(anonymous.status).toBe(204);
    cookieFor(anonymous, true, true);
  },
);

dbTest(
  'changing or clearing contact email preserves login, verification and session',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { cookie, info } = await f.signIn((await f.issue()).code);

    for (const email of ['changed@example.test', null]) {
      await withNow(f.db, () =>
        f.db.query('update person set email = $1 where id = $2', [
          email,
          OPERATOR,
        ]),
      );
      const response = await f.session(cookie);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(info);
      expect((await access(f.db, OPERATOR)).verified).toBe(true);
    }
  },
);

dbTest(
  'first verification revokes only the proven person’s prior access in one audited transaction',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const first = await seedAccess(f, OPERATOR);
    const second = await seedAccess(f, OPERATOR);
    await seedAccess(f, MEMBER);
    const before = await access(f.db, OPERATOR);
    const unaffected = await access(f.db, MEMBER);
    const { code } = await f.issue();

    const rejected = await f.invalid(wrong(code));
    expect(await access(f.db, OPERATOR)).toEqual(before);
    expect(await access(f.db, MEMBER)).toEqual(unaffected);
    const failedWrites = await audit(f.db, rejected);
    expect(
      failedWrites.every((row) => row.table_name === 'auth_verification'),
    ).toBe(true);

    const { response, info, cookie } = await f.signIn(code);
    expect(await access(f.db, OPERATOR)).toEqual({
      verified: true,
      links: [],
      sessions: [info.session.id],
    });
    expect(await access(f.db, MEMBER)).toEqual(unaffected);
    expect((await f.session(cookie)).status).toBe(200);

    const writes = await audit(f.db, response);
    const deletions = writes
      .filter(
        (row) => row.op === 'delete' && row.table_name !== 'auth_verification',
      )
      .map((row) => `${row.table_name}:${row.row_id}`)
      .sort();

    expect(deletions).toEqual(
      [
        `auth_account:${first.link}`,
        `auth_account:${second.link}`,
        `auth_session:${first.session}`,
        `auth_session:${second.session}`,
      ].sort(),
    );
    expect(writes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          table_name: 'person',
          row_id: OPERATOR,
          op: 'update',
          changed_columns: ['email_verified'],
        }),
        expect.objectContaining({
          table_name: 'auth_session',
          row_id: info.session.id,
          op: 'insert',
        }),
      ]),
    );
  },
);

dbTest(
  'repeat verification preserves existing links and active sessions',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const first = await f.signIn((await f.issue()).code);
    const prior = await seedAccess(f, OPERATOR);
    const second = await f.signIn((await f.issue()).code);

    expect(await access(f.db, OPERATOR)).toEqual({
      verified: true,
      links: [prior.link],
      sessions: [
        first.info.session.id,
        prior.session,
        second.info.session.id,
      ].sort(),
    });
    expect((await f.session(first.cookie)).status).toBe(200);
    expect((await f.session(second.cookie)).status).toBe(200);

    const writes = await audit(f.db, second.response);
    expect(
      writes.filter(
        (row) =>
          row.table_name === 'auth_account' ||
          row.table_name === 'person' ||
          (row.table_name === 'auth_session' && row.op === 'delete'),
      ),
    ).toEqual([]);
  },
);

dbTest(
  'failure reading the newly issued session rolls back cleanup, verification, OTP consumption and audits',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await seedAccess(f, OPERATOR);
    await seedAccess(f, MEMBER);
    const before = await access(f.db, OPERATOR);
    const unaffected = await access(f.db, MEMBER);
    const { code } = await f.issue();

    const auditCount = async () =>
      (
        await f.db.query<{ count: string }>(
          `select count(*) as count from global_audit_log where table_name <> 'rate_limit_bucket'`,
        )
      ).rows[0]?.count;
    const count = await auditCount();

    // The real OTP endpoint has completed cleanup and session insertion before
    // verifyCode validates the new cookie through readSession.
    const realStore = database.authStore;
    let reachedReadback = false;
    const injected = vi
      .spyOn(database, 'authStore')
      .mockImplementation((rows) => {
        const store = realStore(rows);
        return {
          ...store,
          session() {
            reachedReadback = true;
            throw new Error('synthetic session readback failure');
          },
        };
      });

    try {
      const response = await f.verify(code);
      expect(reachedReadback).toBe(true);
      expect(response.status).toBe(500);
      expect(response.headers.has('set-cookie')).toBe(false);

      // Both limiter transactions must survive the auth rollback.
      const failed = await f.db.query<{ table_name: string }>(
        'select table_name from global_audit_log where request_id = $1',
        [requestId(response)],
      );
      expect(failed.rows).toEqual([
        { table_name: 'rate_limit_bucket' },
        { table_name: 'rate_limit_bucket' },
      ]);
      expect(await auditCount()).toBe(count);
      expect(await access(f.db, OPERATOR)).toEqual(before);
      expect(await access(f.db, MEMBER)).toEqual(unaffected);
    } finally {
      injected.mockRestore();
    }

    // A successful retry with the same code proves consumption rolled back too.
    const retry = await f.signIn(code);
    expect(await access(f.db, OPERATOR)).toEqual({
      verified: true,
      links: [],
      sessions: [retry.info.session.id],
    });
    expect(await access(f.db, MEMBER)).toEqual(unaffected);
  },
);

dbTest(
  'invariant 10: addresses, real codes, session tokens and cookies never reach logs or problems',
  async ({ freshDb }) => {
    const f = await fixture(freshDb, 'logs');
    const address = `${canary('login')}@example.test`;
    await withNow(f.db, () =>
      f.db.query('update person set login_email = $1 where id = $2', [
        address,
        OPERATOR,
      ]),
    );

    const { code } = await f.issue(address);
    const guess = wrong(code);
    const rejected = await f.invalid(guess, address);
    const { info, cookie } = await f.signIn(code, address);
    const { rows } = await f.db.query<{ token: string }>(
      'select token from auth_session where id = $1',
      [info.session.id],
    );
    const token = z.string().min(1).parse(rows[0]?.token);
    const value = cookie.slice(cookie.indexOf('=') + 1);
    const malformed = canary('invalid-cookie');

    expect((await f.session(cookie)).status).toBe(200);
    expect((await f.session(cookie, 'DELETE')).status).toBe(204);
    const denied = await f.session(`__Host-tactus_session=${malformed}`);
    const body = await denied.clone().text();
    await problem(denied, 'unauthenticated');
    await f.invalid(code, address);

    expect(f.logs.records().length).toBeGreaterThan(0);
    expectNoCanaries(
      [f.logs.text(), body, publicHeaders(rejected), publicHeaders(denied)],
      [
        address,
        code,
        token,
        value,
        decodeURIComponent(value),
        cookie,
        malformed,
      ],
    );
  },
);

dbTest(
  'sessionCookieFor signs an accepted cookie for a provisioned fixture only',
  async ({ freshDb }) => {
    await fixture(freshDb);
    const { app } = setupWithDb(freshDb);
    const cookie = await sessionCookieFor(app, MEMBER);
    const response = await app.request(SESSION, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(SessionInfoSchema.parse(await response.json()).person.id).toBe(
      MEMBER,
    );
    await expect(sessionCookieFor(app, CONTACT_ONLY)).rejects.toThrow(
      'provisioned login',
    );
  },
);

dbTest(
  'lookup refresh audits the anonymous request and does not publish a domain event',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { code } = await f.issue();
    const { info, cookie } = await f.signIn(code);
    vi.setSystemTime(SYNTHETIC_NOW.add({ hours: 25 }).epochMilliseconds);
    const response = await f.session(cookie);
    expect(response.status).toBe(200);
    cookieFor(response, true);
    const next = SessionInfoSchema.parse(await response.json());
    expect(next.session.id).toBe(info.session.id);
    expect(
      Temporal.Instant.compare(next.session.expiresAt, info.session.expiresAt),
    ).toBe(1);
    expect(await audit(f.db, response)).toMatchObject([
      { table_name: 'auth_session', op: 'update', row_id: info.session.id },
    ]);
    expect((await f.db.query('select id from domain_event')).rows).toEqual([]);
  },
);

dbTest(
  'a signed session cannot establish an actor for an unverified login',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { code } = await f.issue();
    const { cookie } = await f.signIn(code);
    await withNow(f.db, () =>
      f.db.query('update person set email_verified=false where id=$1', [
        OPERATOR,
      ]),
    );
    await problem(await f.session(cookie), 'unauthenticated');
    const fresh = await f.issue();
    const next = await f.signIn(fresh.code);
    expect((await f.session(next.cookie)).status).toBe(200);
    await problem(await f.session(cookie), 'unauthenticated');
  },
);

dbTest(
  'verification between session lookup and return cannot revive an unproven token',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const { cookie } = await f.signIn((await f.issue()).code);
    await withNow(f.db, () =>
      f.db.query('update person set email_verified=false where id=$1', [
        OPERATOR,
      ]),
    );
    const { code } = await f.issue();
    const realStore = database.authStore;
    let paused = false;
    let newCookie: string | undefined;
    const hook = vi.spyOn(database, 'authStore').mockImplementation((rows) => {
      const store = realStore(rows);
      return {
        ...store,
        async session(token) {
          const snapshot = await store.session(token);
          if (!paused) {
            paused = true;
            // Complete verification on a separate connection while this request
            // holds its original query result.
            newCookie = (await f.signIn(code)).cookie;
          }
          return snapshot;
        },
      };
    });
    try {
      await problem(await f.session(cookie), 'unauthenticated');
    } finally {
      hook.mockRestore();
    }
    expect(paused).toBe(true);
    expect(newCookie).toBeDefined();
    expect((await f.session(newCookie)).status).toBe(200);
    await problem(await f.session(cookie), 'unauthenticated');
  },
);

dbTest(
  'rejects non-ASCII login addresses before folding case on both routes',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const address = 'Kelvin@example.test';
    for (const response of [
      await f.requestCode(address),
      await f.verify('123456', address),
    ]) {
      expect(response.status).toBe(422);
      expect(await response.text()).not.toContain(address);
    }
    expect(f.mail.sent).toHaveLength(0);
  },
);

async function limited(response: Response, policy: string, capacity: number) {
  const retry = String(3600 / capacity);
  expect(response.status).toBe(429);
  expect(response.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
  expect(response.headers.get('retry-after')).toBe(retry);
  expect(response.headers.get('ratelimit-policy')).toBe(
    '"' + policy + '";q=' + String(capacity) + ';w=3600',
  );
  expect(response.headers.get('ratelimit')).toBe(
    '"' + policy + '";a=0;w=' + retry,
  );
  expect(await response.json()).toEqual({
    type: problemTypeUri('rate-limited'),
    status: 429,
    title: 'Too many requests',
    instance: 'urn:uuid:' + requestId(response),
  });
  return publicHeaders(response);
}

dbTest(
  'the sixth request counts normalized known and unknown logins equally before lookup and mail',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const cookie = await sessionCookieFor(f.app, OPERATOR);
    const readAudit = await captureAuthAudit(f.db);
    const send = (email: string) => {
      const request = jsonPost(CODE, { email });
      request.headers.set('cookie', cookie);
      return f.app.request(request, undefined, {
        incoming: { socket: { remoteAddress: CLIENT_IP } },
      });
    };
    for (let i = 0; i < 5; i++) {
      expect((await send(LOGIN)).status).toBe(202);
      expect((await send(UNKNOWN)).status).toBe(202);
    }
    const lookup = vi.spyOn(database, 'authStore');
    const known = await limited(
      await send(' Operator@EXAMPLE.test '),
      'request-email-code',
      5,
    );
    const unknown = await limited(await send(UNKNOWN), 'request-email-code', 5);
    expect(known).toEqual(unknown);
    expect(lookup).not.toHaveBeenCalled();
    expect(f.mail.sent).toHaveLength(5);
    const audits = await readAudit();
    expect(
      audits.filter((row) => row.table_name === 'rate_limit_bucket'),
    ).toHaveLength(22);
    // Five inserts and four deletes for the known login, including rotations.
    expect(
      audits.filter((row) => row.table_name === 'auth_verification'),
    ).toHaveLength(9);
    const buckets = await f.db.query('select * from rate_limit_bucket');
    expect(buckets.rows).toHaveLength(3);
    for (const value of [LOGIN, UNKNOWN, CLIENT_IP]) {
      expect(
        JSON.stringify([buckets.rows, audits]).toLowerCase(),
      ).not.toContain(value);
    }
  },
);

dbTest(
  'an in-flight plaintext identifier is never used, deleted or copied to new sign-in audits',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    await sessionCookieFor(f.app, OPERATOR);
    const legacy = await f.issue();
    const raw = `sign-in-otp-${LOGIN}`;
    await withNow(f.db, () =>
      f.db.query(
        'update auth_verification set identifier = $1 where identifier = $2',
        [raw, storedIdentifier(f.deps.auth.secret)],
      ),
    );
    const readAudit = await captureAuthAudit(f.db);
    await f.invalid(legacy.code);
    const { code } = await f.issue();
    await f.invalid(wrong(code));
    await f.signIn(code);
    const remaining = await f.db.query(
      'select identifier from auth_verification',
    );
    expect(remaining.rows).toEqual([{ identifier: raw }]);
    const audits = await readAudit();
    expect(
      audits.filter((row) => row.table_name === 'auth_verification'),
    ).toHaveLength(4);
    expect(audits.some((row) => row.table_name === 'auth_session')).toBe(true);
    const buckets = await f.db.query('select * from rate_limit_bucket');
    for (const value of [LOGIN, CLIENT_IP]) {
      expect(JSON.stringify([buckets.rows, audits])).not.toContain(value);
    }
  },
);

dbTest(
  'verification attempts consume a separate ten-guess address bucket',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    for (let i = 0; i < 10; i++) await f.invalid('123456');
    await limited(await f.verify('123456'), 'verify-email-code', 10);
    await f.issue();
  },
);

dbTest(
  'one socket gets 20 requests regardless of spoofed headers, and a new socket has its own budget',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const send = (attempt: number, remoteAddress = '203.0.113.7') => {
      const req = jsonPost(CODE, {
        email: 'stranger' + String(attempt) + '@example.test',
      });
      req.headers.set('cf-connecting-ip', '192.0.2.' + String(attempt));
      return f.app.request(req, undefined, {
        incoming: { socket: { remoteAddress } },
      });
    };
    for (let i = 1; i <= 20; i++) expect((await send(i)).status).toBe(202);
    await limited(await send(21), 'request-email-code-ip', 20);
    expect((await send(21, '203.0.113.8')).status).toBe(202);
  },
);

dbTest(
  'the trusted header shares verification quota across one IPv6 /64 and separates other clients',
  async ({ freshDb }) => {
    const f = await fixture(freshDb);
    const header = 'cf-connecting-ip';
    const app = createApp({
      ...f.deps,
      auth: { ...f.deps.auth, clientIpHeader: header },
    });
    const verify = (attempt: number, ip: string) => {
      const req = jsonPost(CODE + '/verify', {
        email: 'stranger' + String(attempt) + '@example.test',
        code: '123456',
      });
      req.headers.set(header, ip);
      return app.request(req, undefined, {
        incoming: { socket: { remoteAddress: '192.0.2.2' } },
      });
    };
    for (let i = 1; i <= 30; i++)
      expect((await verify(i, '2001:db8::1')).status).toBe(400);
    await limited(
      await verify(31, '2001:0db8:0:0::fe'),
      'verify-email-code-ip',
      30,
    );
    expect((await verify(31, '2001:db8:0:1::1')).status).toBe(400);
    expect((await verify(31, '198.51.100.7')).status).toBe(400);
  },
);
