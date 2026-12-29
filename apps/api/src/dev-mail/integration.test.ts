import { randomBytes } from 'node:crypto';
import { FixedClock } from '@tactus/clock';
import { encodeInstant } from '@tactus/db';
import type { OutboundMail } from '@tactus/mail';
import { createLogger, redactionPolicy } from '@tactus/observability';
import {
  canary,
  captureLogs,
  expectNoCanaries,
} from '@tactus/observability/testing';
import { dbTest, type FreshDb, type TestDbConfig } from '@tactus/test-db';
import {
  ORG_A,
  ORG_B,
  ORG_A_PEOPLE,
  PERSON_LINKED,
  PERSON_UNLINKED,
  SYNTHETIC_NOW,
  asTenant,
  seedOrgs,
  seedTaxonomy,
  withNow,
} from '@tactus/test-db/fixtures';
import { afterEach, expect, test, vi } from 'vitest';
import * as api from '../app.ts';
import { databaseConnector } from '../bin/database.ts';
import { runDevMailSetup } from '../bin/dev-mail-setup.ts';
import { parseAppConfig } from '../config.ts';
import { jsonPost } from '../fixtures/app.ts';
import { startApi } from '../main.ts';
import { openApiDocument } from '../openapi.ts';
import * as server from '../server.ts';
import { createDevMailProvider } from './provider.ts';

const LOGIN = 'admin@synthetic-a.example.test';
const PATH = '/dev/mail';
const MAIL: OutboundMail = {
  origin: { kind: 'platform', purpose: 'auth' },
  stream: 'transactional',
  from: { address: 'login@mail.example.test' },
  to: [{ address: LOGIN.toUpperCase() }],
  subject: 'Synthetic subject',
  text: 'Synthetic body',
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function capture() {
  const clock = new FixedClock(SYNTHETIC_NOW);
  const logs = captureLogs();
  const logger = createLogger({
    clock,
    policy: redactionPolicy([]),
    destination: logs.destination,
  });
  return { clock, logger, logs };
}

function fixture(db: FreshDb, cluster: TestDbConfig) {
  const { clock, logger, logs } = capture();
  const adminUrl = new URL(db.url('app'));
  adminUrl.username = cluster.superuser.user;
  adminUrl.password = cluster.superuser.password;
  const env = {
    DATABASE_URL: db.url('app'),
    TACTUS_ENV: 'preview',
    TACTUS_MAIL_PROVIDER: 'dev',
    TACTUS_MAIL_FROM_DOMAINS: 'mail.example.test',
    TACTUS_AUTH_MAIL_FROM: MAIL.from.address,
    TACTUS_APP_ORIGIN: 'https://preview.example.test',
    TACTUS_AUTH_SECRET: randomBytes(32).toString('hex'),
  };
  const setup = () =>
    runDevMailSetup({
      env: { TACTUS_ENV: 'preview', DATABASE_URL: adminUrl.href },
      logger: capture().logger,
      connect: databaseConnector(logger),
    });
  const admin = () => databaseConnector(logger)(adminUrl.href);
  const provider = createDevMailProvider({
    config: parseAppConfig(env),
    pool: db.appPool(),
    clock,
    logger,
  });
  const records = async () => {
    const app = await db.app();
    return (
      await app.query<{ subject: string; text_body: string }>(
        'select subject, text_body from tactus_dev.dev_mail_message order by xmin::text::bigint',
      )
    ).rows;
  };
  const start = async (overrides: Record<string, string> = {}) => {
    const created = vi.spyOn(api, 'createApp');
    const listen = vi.spyOn(server, 'startServer').mockResolvedValue({
      port: 8080,
      close: () => Promise.resolve(),
    });
    const running = await startApi({ ...env, ...overrides }, clock, logger);
    return { running, listen, result: created.mock.results[0] };
  };
  const withApp = async (
    work: (app: ReturnType<typeof api.createApp>) => Promise<void>,
  ) => {
    const { running, result } = await start();
    try {
      if (!running || result?.type !== 'return')
        throw new Error('Expected a running preview');
      await work(result.value);
    } finally {
      await running?.close();
    }
  };
  return { clock, logs, provider, setup, admin, records, start, withApp };
}

async function seed(db: FreshDb, live = false) {
  const migrator = await db.migrator();
  await seedTaxonomy(migrator);
  if (live) await seedOrgs(migrator, { live: [ORG_B] });
  await withNow(migrator, async () => {
    await migrator.query(
      "update public.org set slug = case id when $1 then 'synthetic-a' else 'synthetic-b' end",
      [ORG_A],
    );
    // Login is explicitly provisioned and deliberately differs from the contact address.
    await migrator.query(
      'update public.person set login_email = case id when $1 then $2 else $3 end where id in ($1, $4)',
      [PERSON_LINKED, LOGIN, 'member@example.test', PERSON_UNLINKED],
    );
  });
  await asTenant(migrator, ORG_A, () =>
    migrator.query(
      'update public.org_person set person_id = $1 where org_id = $2 and id = $3',
      [PERSON_UNLINKED, ORG_A, ORG_A_PEOPLE[1]?.id],
    ),
  );
  return migrator;
}

test('setup refuses non-preview or ambiguous configuration before connecting', async () => {
  const { logger, logs } = capture();
  const marker = canary('setup-password');
  const url = `postgres://admin:${marker}@db.example.test/preview`;
  const connect = vi.fn(() => Promise.reject(new Error(marker)));
  for (const settings of [
    ...[undefined, 'local', 'staging', 'production', 'preview '].map(
      (TACTUS_ENV) => ({ TACTUS_ENV }),
    ),
    { TACTUS_MAIL_PROVIDER: 'smtp' },
    ...[
      undefined,
      '',
      'postgres://admin@db.example.test/preview',
      url.replace('admin:', 'tactus_app:'),
      url + '?user=other',
      url + '?options=override',
    ].map((DATABASE_URL) => ({ DATABASE_URL })),
  ]) {
    expect(
      await runDevMailSetup({
        env: { TACTUS_ENV: 'preview', DATABASE_URL: url, ...settings },
        logger,
        connect,
      }),
    ).toBe(2);
  }
  expect(connect).not.toHaveBeenCalled();
  expect(
    await runDevMailSetup({
      env: { TACTUS_ENV: 'preview', DATABASE_URL: url },
      logger,
      connect,
    }),
  ).toBe(1);
  expectNoCanaries(logs.records(), [marker]);
});

dbTest(
  'setup is idempotent and only grants the app usage, select, insert and delete',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    await seed(freshDb);
    expect(await f.setup()).toBe(0);
    await f.provider.send(MAIL);
    expect(await f.setup()).toBe(0);
    expect(await f.records()).toEqual([
      { subject: MAIL.subject, text_body: MAIL.text },
    ]);
    const app = await freshDb.app();
    expect(
      (
        await app.query(`
    select grantee::regrole::text as role, privilege_type as privilege
    from pg_namespace, lateral aclexplode(nspacl)
    where nspname='tactus_dev' and grantee <> nspowner
    union all
    select grantee::regrole::text, privilege_type from pg_class, lateral aclexplode(relacl)
    where oid = 'tactus_dev.dev_mail_message'::regclass and grantee <> relowner
    order by privilege`)
      ).rows,
    ).toEqual(
      ['DELETE', 'INSERT', 'SELECT', 'USAGE'].map((privilege) => ({
        role: 'tactus_app',
        privilege,
      })),
    );
    await expect(
      app.query("update tactus_dev.dev_mail_message set subject = 'changed'"),
    ).rejects.toMatchObject({ code: '42501' });
    expect(
      (await app.query('delete from tactus_dev.dev_mail_message')).rowCount,
    ).toBe(1);
  },
);

for (const state of ['non-synthetic', 'live']) {
  dbTest(
    `preview setup refuses a ${state} target before creating anything`,
    async ({ freshDb, tactusTestDb }) => {
      const f = fixture(freshDb, tactusTestDb);
      if (state === 'non-synthetic') await seedOrgs(await freshDb.migrator());
      else await seed(freshDb, true);
      expect(await f.setup()).toBe(2);
      expect(
        (
          await (
            await freshDb.app()
          ).query("select 1 from pg_namespace where nspname='tactus_dev'")
        ).rows,
      ).toEqual([]);
    },
  );
}

for (const state of [
  'non-synthetic',
  'live',
  'missing',
  'bad column',
  'missing constraint',
  'extra grant',
  'non-fixture sender',
] as const) {
  dbTest(
    `preview startup refuses a ${state} target without listening`,
    async ({ freshDb, tactusTestDb }) => {
      const f = fixture(freshDb, tactusTestDb);
      if (state !== 'missing') expect(await f.setup()).toBe(0);
      if (state === 'non-synthetic' || state === 'live') {
        if (state === 'non-synthetic') await seedOrgs(await freshDb.migrator());
        else await seed(freshDb, true);
      } else if (state !== 'missing' && state !== 'non-fixture sender') {
        const admin = await f.admin();
        try {
          await admin.query(
            state === 'bad column'
              ? 'alter table tactus_dev.dev_mail_message alter column text_body drop not null'
              : state === 'missing constraint'
                ? 'alter table tactus_dev.dev_mail_message drop constraint dev_mail_message_origin_check'
                : 'grant update on tactus_dev.dev_mail_message to tactus_app',
          );
        } finally {
          await admin.end();
        }
        expect(await f.setup()).toBe(2);
      }
      const { running, listen } = await f.start(
        state === 'non-fixture sender'
          ? {
              TACTUS_MAIL_FROM_DOMAINS: 'other.invalid',
              TACTUS_AUTH_MAIL_FROM: 'login@other.invalid',
            }
          : {},
      );
      await running?.close();
      expect(running).toBeUndefined();
      expect(listen).not.toHaveBeenCalled();
      expect(f.logs.records()).toEqual([
        {
          level: 'fatal',
          time: SYNTHETIC_NOW.toString(),
          msg: 'Preview mail safety check failed',
        },
      ]);
    },
  );
}

dbTest(
  'only linked open admin logins are hinted and the displayed code signs in',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    const migrator = await seed(freshDb);
    vi.useFakeTimers({
      toFake: ['Date'],
      now: SYNTHETIC_NOW.epochMilliseconds,
    });
    await f.withApp(async (app) => {
      expect(JSON.stringify(openApiDocument(app))).not.toContain(PATH);
      const hints = await (await app.request(PATH)).text();
      expect(hints).toContain('synthetic-a');
      expect(hints).toContain('synthetic-b');
      expect(hints.split(LOGIN)).toHaveLength(3);
      expect(hints).not.toContain('member@example.test');
      expect(hints).not.toContain('linked@example.test');

      await asTenant(migrator, ORG_B, () =>
        migrator.query(
          `update role_assignment set valid_during = tstzrange(lower(valid_during), $2)
         where org_id = $1 and role = 'org_admin'`,
          [ORG_B, encodeInstant(SYNTHETIC_NOW)],
        ),
      );
      const after = await (await app.request(PATH)).text();
      expect(after).toContain('synthetic-a');
      expect(after).not.toContain('synthetic-b');
      const env = { incoming: { socket: { remoteAddress: '203.0.113.2' } } };
      const request = (path: string, body: unknown) =>
        app.request(jsonPost(path, body), undefined, env);
      const codePath = '/api/v1/auth/email-code';
      expect((await request(codePath, { email: LOGIN })).status).toBe(202);
      const messages = await f.records();
      expect(messages).toHaveLength(1);
      const text = await (await app.request(PATH)).text();
      const code = text.match(/<pre>Your sign-in code is (\d{6})\./)?.[1];
      if (!code) throw new Error('Expected a preview sign-in code');
      expect(messages[0]?.text_body).toContain(code);
      const signedIn = await request(codePath + '/verify', {
        email: LOGIN,
        code,
      });
      expect(signedIn.status).toBe(200);
      expect(signedIn.headers.has('set-cookie')).toBe(true);
      expect(await signedIn.json()).toMatchObject({
        person: { id: PERSON_LINKED },
      });
      expectNoCanaries(f.logs.records(), [
        LOGIN,
        MAIL.from.address,
        'Your Tactus sign-in code',
        'Your sign-in code is ' + code,
      ]);
    });
  },
);

dbTest(
  'admin hints are capped per org and a non-fixture login prevents disclosure',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    const migrator = await seed(freshDb);
    await asTenant(migrator, ORG_A, async () => {
      for (let i = 1; i <= 11; i++) {
        const suffix = String(i).padStart(2, '0');
        const id = '01920000-0000-7000-8000-0000000124' + suffix;
        await migrator.query(
          `insert into person (id, given_name, login_email, hide_declined_events) values ($1, 'Admin', $2, false)`,
          [id, 'admin-' + suffix + '@example.test'],
        );
        await migrator.query(
          `insert into org_person (org_id, id, person_id, given_name, shared_fields, overridden_fields)
           values ($1, $2, $2, 'Admin', '{}', '{}')`,
          [ORG_A, id],
        );
        await migrator.query(
          `insert into role_assignment (org_id, id, org_person_id, role, valid_during)
           values ($1, $2, $2, 'org_admin', tstzrange($3, null))`,
          [ORG_A, id, encodeInstant(SYNTHETIC_NOW)],
        );
      }
    });
    await f.withApp(async (app) => {
      const page = await (await app.request(PATH)).text();
      // Ten in A and the original linked login in B.
      expect(page.match(/@/g)).toHaveLength(11);
      const marker = canary('login');
      await withNow(migrator, () =>
        migrator.query('update person set login_email = $1 where id = $2', [
          marker + '@other.invalid',
          PERSON_LINKED,
        ]),
      );
      const refused = await app.request(PATH);
      expect(refused.status).toBe(404);
      expectNoCanaries(
        [await refused.text(), f.logs.records()],
        [marker, LOGIN],
      );
    });
  },
);

dbTest(
  'preview mail is plain text, escaped, private to the preview and absent from logs',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    const subject = canary('subject'),
      body = canary('body'),
      recipient = canary('recipient'),
      code = canary('code');
    const risk = '<script>"><img onerror>&lt;';
    const email = recipient + '@example.test';
    const result = await f.provider.send({
      ...MAIL,
      to: [{ address: email.toUpperCase() }],
      subject: subject + risk,
      text: body + risk + code,
      html: '<p>unrendered HTML</p>',
    });
    expect(result.messageId).toMatch(/^<[^@]+@mail\.example\.test>$/);
    const appRole = await freshDb.app();
    expect(
      (
        await appRole.query(
          'select id, origin, to_addresses, text_body from tactus_dev.dev_mail_message',
        )
      ).rows,
    ).toEqual([
      {
        id: result.providerMessageId,
        origin: 'platform',
        to_addresses: [email],
        text_body: body + risk + code,
      },
    ]);
    expect(f.logs.records()).toEqual([
      {
        level: 'info',
        time: SYNTHETIC_NOW.toString(),
        msg: 'mail sent',
        provider: 'dev',
        origin: 'platform',
        stream: 'transactional',
        recipients: 1,
        providerMessageId: result.providerMessageId,
      },
    ]);
    await f.withApp(async (app) => {
      const response = await app.request(PATH);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe(
        'text/html; charset=utf-8',
      );
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('x-robots-tag')).toBe('noindex');
      expect(response.headers.get('content-security-policy')).toBe(
        "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      const page = await response.text();
      expect(page).toContain(
        'Preview only: synthetic data. Mail sent by this preview appears here instead of being delivered.',
      );
      expect(page).toContain(SYNTHETIC_NOW.toString());
      expect(page).toContain(email);
      const escaped = '&lt;script&gt;&quot;&gt;&lt;img onerror&gt;&amp;lt;';
      expect(page).toContain(subject + escaped);
      expect(page).toContain(`<pre>${body}${escaped}${code}</pre>`);
      expect(page).not.toMatch(/<script|<img|<form|unrendered HTML/i);
    });
    expectNoCanaries(f.logs.records(), [
      subject,
      body,
      code,
      recipient,
      recipient.toUpperCase(),
    ]);
  },
);

dbTest(
  'malformed mail, non-fixture addresses and org messages are never stored',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    const marker = canary('invalid');
    await expect(
      f.provider.send({ ...MAIL, subject: marker + '\n' }),
    ).rejects.toMatchObject({ code: 'invalid_message', retryable: false });
    await expect(
      f.provider.send({
        ...MAIL,
        to: [{ address: marker + '@other.invalid' }],
      }),
    ).rejects.toMatchObject({ code: 'config', retryable: false });
    await expect(
      f.provider.send({ ...MAIL, origin: { kind: 'org', orgId: ORG_A } }),
    ).rejects.toMatchObject({ code: 'config', retryable: false });
    expect(await f.records()).toEqual([]);
    expectNoCanaries(f.logs.records(), [marker]);
  },
);

for (const unsafe of [
  'new org',
  'live status',
  'public read grant',
  'hidden orgs',
]) {
  dbTest(
    `every read and send fails closed after startup with ${unsafe}`,
    async ({ freshDb, tactusTestDb }) => {
      const f = fixture(freshDb, tactusTestDb);
      expect(await f.setup()).toBe(0);
      if (unsafe !== 'new org') await seed(freshDb);
      const marker = canary('stored-code');
      await f.provider.send({ ...MAIL, text: marker });
      await f.withApp(async (app) => {
        expect(await (await app.request(PATH)).text()).toContain(marker);
        const migrator = await freshDb.migrator();
        if (unsafe === 'new org') await seedOrgs(migrator);
        else if (unsafe === 'live status')
          await seedOrgs(migrator, { live: [ORG_B] });
        else if (unsafe === 'hidden orgs')
          await migrator.query(
            'alter table public.org enable row level security',
          );
        else {
          const admin = await f.admin();
          try {
            await admin.query(
              'grant select on tactus_dev.dev_mail_message to public',
            );
          } finally {
            await admin.end();
          }
        }
        const before = f.logs.records().length;
        await expect(f.provider.send(MAIL)).rejects.toMatchObject({
          code: 'config',
          retryable: false,
        });
        if (unsafe !== 'public read grant') {
          expect(f.logs.records().slice(before)).toEqual([
            {
              level: 'error',
              time: SYNTHETIC_NOW.toString(),
              msg: 'dev mail refused: non-synthetic data',
            },
          ]);
        }
        expect(await f.records()).toHaveLength(1);
        const refused = await app.request(PATH);
        expect(refused.status).toBe(404);
        expectNoCanaries(await refused.text(), [marker, LOGIN]);
        expectNoCanaries(f.logs.records(), [marker, LOGIN]);
      });
    },
  );
}

dbTest(
  'retention keeps the latest 200 messages and the page shows 50, including tied instants',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    const subjects = Array.from(
      { length: 205 },
      (_, index) => `Synthetic #${String(index)}`,
    );
    for (const subject of subjects) await f.provider.send({ ...MAIL, subject });
    expect((await f.records()).map((row) => row.subject)).toEqual(
      subjects.slice(-200),
    );
    await f.withApp(async (app) => {
      const page = await (await app.request(PATH)).text();
      expect(
        Array.from(page.matchAll(/<h3>([^<]+)<\/h3>/g), (match) => match[1]),
      ).toEqual(subjects.slice(-50).reverse());
    });
  },
);
