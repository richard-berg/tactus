import { randomBytes } from 'node:crypto';
import { FixedClock } from '@tactus/clock';
import { encodeInstant, grantPlatformOperator } from '@tactus/db';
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
import { runPreviewLogins } from '../../../../packages/synthetic/src/bin/preview-logins.ts';
import { main as runSeed } from '../../../../packages/synthetic/src/bin/seed.ts';
import * as api from '../app.ts';
import { databaseConnector } from '../bin/database.ts';
import { runDevMailSetup } from '../bin/dev-mail-setup.ts';
import { parseAppConfig } from '../config.ts';
import { jsonPost } from '../fixtures/app.ts';
import { startApi } from '../main.ts';
import { openApiDocument } from '../openapi.ts';
import * as server from '../server.ts';
import { createDevMailProvider } from './provider.ts';
import { PreviewRefused, withPreviewMail } from './storage.ts';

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
  const provision = (settings: Record<string, string | undefined> = {}) =>
    runPreviewLogins({ ...env, ...settings }, clock, logger);
  const seedPreview = (orgs = 1) =>
    runSeed(
      ['--seed', 'preview-sign-in', '--orgs', String(orgs)],
      env,
      clock,
      logger,
    );
  const preview = {
    config: parseAppConfig(env),
    pool: db.appPool(),
  };
  const provider = createDevMailProvider({ ...preview, clock, logger });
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
  return {
    clock,
    logs,
    preview,
    provider,
    setup,
    admin,
    records,
    start,
    withApp,
    provision,
    seedPreview,
  };
}

dbTest(
  'explicit provisioning gives only a freshly seeded admin an audited, usable preview login',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    expect(await f.provision()).toBe(2);
    expect(await f.seedPreview()).toBe(0);
    const migrator = await freshDb.migrator();
    const logins = async () =>
      (
        await migrator.query<{
          id: string;
          login_email: string;
          email: string;
          email_verified: boolean;
        }>(
          'select id, login_email, email, email_verified from person where login_email is not null',
        )
      ).rows;
    expect(await logins()).toEqual([]);
    for (const TACTUS_ENV of [
      undefined,
      'local',
      'staging',
      'production',
      'Preview',
      'preview ',
    ]) {
      expect(await f.provision({ TACTUS_ENV })).toBe(2);
    }
    for (const TACTUS_MAIL_PROVIDER of [undefined, 'smtp', 'ses', 'dev ']) {
      expect(await f.provision({ TACTUS_MAIL_PROVIDER })).toBe(2);
    }
    for (const DATABASE_URL of [
      undefined,
      freshDb.url('worker'),
      freshDb.url('app') + '?user=postgres',
    ]) {
      expect(await f.provision({ DATABASE_URL })).toBe(2);
    }
    expect(await logins()).toEqual([]);
    expect(await f.provision()).toBe(0);
    expect(await f.provision()).toBe(0);
    const people = await logins();
    expect(people).toHaveLength(1);
    const admin = people[0];
    if (!admin) throw new Error('Missing preview admin');
    const email = `preview-admin-${admin.id}@example.test`;
    expect(admin.login_email).toBe(email);
    expect(admin.email).not.toBe(email);
    expect(admin.email_verified).toBe(false);
    expect(
      (
        await migrator.query(`
    select row_id, actor_kind, db_role, changed_columns
    from global_audit_log where actor_purpose = 'seed.preview_admins'
    and table_name = 'person' and op = 'update'`)
      ).rows,
    ).toEqual([
      {
        row_id: admin.id,
        actor_kind: 'system',
        db_role: 'tactus_app',
        changed_columns: ['login_email'],
      },
    ]);
    vi.useFakeTimers({
      toFake: ['Date'],
      now: SYNTHETIC_NOW.epochMilliseconds,
    });
    await f.withApp(async (app) => {
      const hints = await (await app.request(PATH)).text();
      expect(hints).toContain(email);
      expect(hints).not.toContain(admin.email);
      const env = { incoming: { socket: { remoteAddress: '203.0.113.2' } } };
      const codePath = '/api/v1/auth/email-code';
      const sent = await app.request(
        jsonPost(codePath, { email }),
        undefined,
        env,
      );
      expect(sent.status).toBe(202);
      const page = await (await app.request(PATH)).text();
      const code = page.match(/<pre>Your sign-in code is (\d{6})\./)?.[1];
      if (!code) throw new Error('Missing preview code');
      const signedIn = await app.request(
        jsonPost(codePath + '/verify', { email, code }),
        undefined,
        env,
      );
      expect(signedIn.status).toBe(200);
      expect(await signedIn.json()).toMatchObject({ person: { id: admin.id } });
    });
    expect(await f.provision()).toBe(2);
    expectNoCanaries(f.logs.records(), [
      email,
      admin.email,
      tactusTestDb.app.password,
    ]);
  },
  60000,
);

async function seed(
  db: FreshDb,
  state: 'safe' | 'non-synthetic' | 'live' | 'platform operator' = 'safe',
) {
  const migrator = await db.migrator();
  await seedTaxonomy(migrator);
  if (state === 'live') await seedOrgs(migrator, { live: [ORG_B] });
  await withNow(migrator, async () => {
    // The general product fixture includes an operator. Previews must have none.
    await migrator.query('delete from public.platform_operator');
    if (state !== 'non-synthetic')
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
  if (state === 'platform operator')
    await grantPlatformOperator(
      migrator,
      new FixedClock(SYNTHETIC_NOW),
      PERSON_LINKED,
    );
  return migrator;
}

dbTest(
  'provisioning refuses a synthetic-looking org without an authentic seed transaction',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    const migrator = await freshDb.migrator();
    await seedTaxonomy(migrator);
    await withNow(migrator, async () => {
      await migrator.query('delete from platform_operator');
      await migrator.query("update org set slug = 'synthetic-' || slug");
    });
    expect(await f.provision()).toBe(2);
    expect(
      (
        await migrator.query(
          'select 1 from person where login_email is not null',
        )
      ).rows,
    ).toEqual([]);
  },
);

async function seededAdmin(db: FreshDb) {
  const migrator = await db.migrator();
  const [org, second] = (
    await migrator.query<{ id: string }>('select id from org order by id')
  ).rows;
  if (!org) throw new Error('Expected a seeded org');
  const admin = await asTenant(
    migrator,
    org.id,
    async () =>
      (
        await migrator.query<{ id: string }>(
          `
      select op.person_id as id from org_person op
      join role_assignment r on r.org_id = op.org_id and r.org_person_id = op.id
      where op.org_id = $1 and r.role = 'org_admin'`,
          [org.id],
        )
      ).rows[0],
  );
  if (!admin) throw new Error('Expected a seeded administrator');
  return { admin, second, migrator };
}

dbTest(
  'an operator or a second org link blocks every login until resolved',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    expect(await f.seedPreview(2)).toBe(0);
    const { admin, second, migrator } = await seededAdmin(freshDb);
    if (!second) throw new Error('Expected two seeded orgs');
    const count = async () =>
      (
        await migrator.query<{ n: number }>(
          'select count(login_email)::int as n from person',
        )
      ).rows[0]?.n;
    await grantPlatformOperator(migrator, f.clock, admin.id);
    expect(await f.provision()).toBe(2);
    expect(await count()).toBe(0);
    await withNow(migrator, () =>
      migrator.query('delete from platform_operator where person_id = $1', [
        admin.id,
      ]),
    );
    const linked = await asTenant(migrator, second.id, () =>
      migrator.query(
        `update org_person set person_id = $1 where org_id = $2
        and id = (select id from org_person where org_id = $2 and person_id is null limit 1)`,
        [admin.id, second.id],
      ),
    );
    expect(linked.rowCount).toBe(1);
    expect(await f.provision()).toBe(2);
    expect(await count()).toBe(0);
    await asTenant(migrator, second.id, () =>
      migrator.query(
        'update org_person set person_id = null where org_id = $1 and person_id = $2',
        [second.id, admin.id],
      ),
    );
    expect(await f.provision()).toBe(0);
    expect(await count()).toBe(2);
  },
  60000,
);

dbTest(
  'provisioning refuses missing setup, conflicting identities and later edits without overwriting logins',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.seedPreview()).toBe(0);
    expect(await f.provision()).toBe(2);
    expect(await f.setup()).toBe(0);
    const { admin, migrator } = await seededAdmin(freshDb);
    const other = (
      await migrator.query<{ id: string }>(
        'select id from person where id <> $1 limit 1',
        [admin.id],
      )
    ).rows[0];
    if (!other) throw new Error('Expected another seeded person');
    const login = `preview-admin-${admin.id}@example.test`;
    const marker = canary('prior-login') + '@example.test';
    const setLogin = (id: string, value: string | null) =>
      withNow(migrator, () =>
        migrator.query('update person set login_email = $1 where id = $2', [
          value,
          id,
        ]),
      );
    const logins = async () =>
      (
        await migrator.query<{ id: string; login_email: string }>(
          'select id, login_email from person where login_email is not null',
        )
      ).rows;
    await setLogin(other.id, login);
    expect(await f.provision()).toBe(2);
    expect(await logins()).toEqual([{ id: other.id, login_email: login }]);
    await setLogin(other.id, null);
    await withNow(migrator, () =>
      migrator.query('update person set email = $1 where id = $2', [
        login.toUpperCase(),
        other.id,
      ]),
    );
    expect(await f.provision()).toBe(2);
    expect(await logins()).toEqual([]);
    await withNow(migrator, () =>
      migrator.query('update person set email = null where id = $1', [
        other.id,
      ]),
    );
    await setLogin(admin.id, marker);
    expect(await f.provision()).toBe(2);
    expect(await logins()).toEqual([{ id: admin.id, login_email: marker }]);
    await setLogin(admin.id, null);
    // Clearing a prior login doesn't turn a modified identity into a fresh seed.
    expect(await f.provision()).toBe(2);
    expect(await logins()).toEqual([]);
    expectNoCanaries(f.logs.records(), [login, marker]);
  },
  60000,
);

dbTest(
  'an extra admin granted after the seed refuses the entire provisioning transaction',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    expect(await f.seedPreview()).toBe(0);
    const migrator = await freshDb.migrator();
    const org = (await migrator.query<{ id: string }>('select id from org'))
      .rows[0];
    if (!org) throw new Error('Expected a seeded org');
    const inserted = await asTenant(migrator, org.id, () =>
      migrator.query(
        `
      insert into role_assignment (org_id,id,org_person_id,role,valid_during)
      select op.org_id,'01920000-0000-7000-8000-000000012499',op.id,'org_admin',tstzrange($2,null)
      from org_person op where op.org_id=$1 and op.person_id is not null
        and not exists (select 1 from role_assignment r where r.org_id=$1 and r.org_person_id=op.id and r.role='org_admin')
      limit 1`,
        [org.id, encodeInstant(SYNTHETIC_NOW)],
      ),
    );
    expect(inserted.rowCount).toBe(1);
    expect(await f.provision()).toBe(2);
    expect(
      (
        await migrator.query(
          'select 1 from person where login_email is not null',
        )
      ).rows,
    ).toEqual([]);
  },
  60000,
);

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

for (const state of ['non-synthetic', 'live', 'platform operator'] as const) {
  dbTest(
    `preview setup refuses a ${state} target before creating anything`,
    async ({ freshDb, tactusTestDb }) => {
      const f = fixture(freshDb, tactusTestDb);
      await seed(freshDb, state);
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
  'platform operator',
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
      if (
        state === 'non-synthetic' ||
        state === 'live' ||
        state === 'platform operator'
      ) {
        await seed(freshDb, state);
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
    const grant = canary('review-grant');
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
      const response = await app.request(PATH + '?grant=' + grant, {
        headers: {
          Authorization: 'Bearer ' + grant,
          Cookie: '__Host-review=' + grant,
          Referer: 'https://preview.example.test/?grant=' + grant,
        },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('cross-origin-resource-policy')).toBe(
        'same-origin',
      );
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
      expectNoCanaries([page, Object.fromEntries(response.headers)], [grant]);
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
      grant,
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

dbTest(
  'org allowlisting cannot widen preview capture or expose a mixed-recipient message',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    await seed(freshDb);
    expect(await f.setup()).toBe(0);
    const marker = canary('allowlisted');
    const code = canary('code');
    const grant = canary('review-grant');
    const address = marker + '@example.test.other.invalid';
    const migrator = await freshDb.migrator();
    await asTenant(migrator, ORG_A, () =>
      migrator.query(
        'insert into mail_allowlist_entry (org_id, id, address, created_at) values ($1, $2, $3, public.tactus_now())',
        [ORG_A, '01920000-0000-7000-8000-000000007f02', address],
      ),
    );
    const mixed = [...MAIL.to, { address }];
    const attempts: OutboundMail[] = [
      { ...MAIL, to: mixed },
      { ...MAIL, cc: [{ address }] },
      { ...MAIL, bcc: [{ address }] },
      { ...MAIL, replyTo: [{ address }] },
      { ...MAIL, origin: { kind: 'org', orgId: ORG_A }, to: mixed },
    ];
    for (const input of attempts) {
      await expect(f.provider.send(input)).rejects.toMatchObject({
        code: 'config',
        retryable: false,
      });
    }
    expect(await f.records()).toEqual([]);
    // A row inserted outside the provider must still pass the read guard.
    const appRole = await freshDb.app();
    await appRole.query(
      `insert into tactus_dev.dev_mail_message
        (id, received_at, origin, to_addresses, subject, text_body)
        values ($1, $2, 'platform', $3, 'Synthetic subject', $4)`,
      [
        '01920000-0000-7000-8000-000000007f03',
        encodeInstant(SYNTHETIC_NOW),
        [LOGIN, address],
        code,
      ],
    );
    await f.withApp(async (app) => {
      const refused = await app.request(PATH + '?grant=' + grant, {
        headers: { Cookie: '__Host-review=' + grant },
      });
      expect(refused.status).toBe(404);
      expect(refused.headers.get('cache-control')).toBe('no-store');
      expect(refused.headers.get('referrer-policy')).toBe('no-referrer');
      expectNoCanaries(
        [
          await refused.text(),
          Object.fromEntries(refused.headers),
          f.logs.records(),
        ],
        [marker, code, LOGIN, grant],
      );
    });
  },
);

for (const unsafe of [
  'new org',
  'live status',
  'platform operator',
  'hidden platform operator',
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
        if (unsafe === 'new org') await seed(freshDb, 'non-synthetic');
        else if (unsafe === 'live status') {
          await seedOrgs(migrator, { live: [ORG_B] });
          await withNow(migrator, () =>
            migrator.query('delete from public.platform_operator'),
          );
        } else if (
          unsafe === 'platform operator' ||
          unsafe === 'hidden platform operator'
        ) {
          await grantPlatformOperator(migrator, f.clock, PERSON_LINKED);
          if (unsafe === 'hidden platform operator') {
            await migrator.query(
              'alter table public.platform_operator enable row level security',
            );
            expect(
              (
                await (
                  await freshDb.app()
                ).query('select 1 from public.platform_operator')
              ).rows,
            ).toEqual([]);
          }
        } else if (unsafe === 'hidden orgs')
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
        expect(await f.provision()).toBe(2);
        const refused = await app.request(PATH);
        expect(refused.status).toBe(404);
        expectNoCanaries(await refused.text(), [marker, LOGIN]);
        expectNoCanaries(f.logs.records(), [marker, LOGIN]);
      });
    },
  );
}

dbTest(
  'a platform grant during a guarded operation prevents releasing its result',
  async ({ freshDb, tactusTestDb }) => {
    const f = fixture(freshDb, tactusTestDb);
    expect(await f.setup()).toBe(0);
    const migrator = await seed(freshDb);
    await expect(
      withPreviewMail(f.preview, 'read', async () => {
        // This is a separate committed transaction, after the initial guard.
        await grantPlatformOperator(migrator, f.clock, PERSON_UNLINKED);
        return 'withheld';
      }),
    ).rejects.toBeInstanceOf(PreviewRefused);
    expect(
      (await migrator.query('select person_id from public.platform_operator'))
        .rows,
    ).toEqual([{ person_id: PERSON_UNLINKED }]);
  },
);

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
