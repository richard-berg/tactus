import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { FixedClock, Temporal } from '@tactus/clock';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { captureLogs } from '@tactus/observability/testing';
import { checkRlsCoverage, checkAuditCoverage } from '@tactus/db';
import { asTenant } from '@tactus/test-db/fixtures';
import { dbTest } from '@tactus/test-db';
import { expect, test } from 'vitest';
import { seedSyntheticOrgs } from '../seed/command.ts';
import { generateOrgs } from '../generate-orgs.ts';
import { generateOrg } from '../generate.ts';
import { canonical } from '../testing/helpers.ts';
import { GENERATOR_VERSION } from './dump.ts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { checkDatabase, SeedRefused } from './guard.ts';
import { main } from './seed.ts';
import { parseSeedOptions, generationOptions } from './options.ts';

const clock = new FixedClock(Temporal.Instant.from('2026-11-05T16:31:00Z'));
const args = [
  '--seed',
  'batch',
  '--orgs',
  '3',
  '--preset',
  'tiny',
  '--concurrency',
  '2',
];
function capture() {
  const logs = captureLogs();
  return {
    logs,
    logger: createLogger({
      clock,
      policy: redactionPolicy([]),
      destination: logs.destination,
    }),
  };
}

test('seed options use midnight UTC for now and reject ambiguous invocations', () => {
  const options = parseSeedOptions(['--', ...args, '--anchor', 'now'], clock);
  expect(options.anchor.toString()).toBe('2026-11-05T00:00:00Z');
  expect(generationOptions(options)).toMatchObject({
    shape: 'tiny',
    count: 3,
    sharedPersonRate: 0.05,
  });
  for (const invalid of [
    ['--orgs', '0'],
    ['--bad'],
    ['--dump'],
    ['--anchor', 'yesterday'],
    ['--seed', 'other'],
  ]) {
    expect(() => parseSeedOptions([...args, ...invalid], clock)).toThrow();
  }
});

test('generator version matches the tiny golden plan', () => {
  expect(GENERATOR_VERSION).toBe(
    createHash('sha256')
      .update(canonical(generateOrg({ seed: 'golden' })))
      .digest('hex'),
  );
});

test('the API has no runtime dependency on the seeder', async () => {
  const manifest: unknown = JSON.parse(
    await readFile(
      new URL('../../../../apps/api/package.json', import.meta.url),
      'utf8',
    ),
  );
  expect(manifest).not.toHaveProperty(['dependencies', '@tactus/synthetic']);
});

dbTest(
  'the CLI seeds through system commands and refuses duplicate plans',
  async ({ freshDb }) => {
    const { logger, logs } = capture();
    const env = { DATABASE_URL: freshDb.url('app') };
    expect(await main(args, env, clock, logger)).toBe(0);
    const db = await freshDb.migrator();
    const counts = async () =>
      (
        await db.query<{ orgs: string; people: string; links: string }>(
          'select (select count(*) from org) as orgs,(select count(*) from person) as people,(select count(*) from person_org_link) as links',
        )
      ).rows;
    const before = await counts();
    const plans = [
      ...generateOrgs(generationOptions(parseSeedOptions(args, clock))),
    ];
    const people = plans.flatMap((plan) => plan.rows.person);
    const links = plans.flatMap((plan) =>
      plan.rows.orgPerson.filter((row) => row.personId !== null),
    );
    const shared = plans.flatMap((plan) => plan.externalPersonPlanIds ?? []);
    expect(shared.length).toBeGreaterThan(0);
    expect(before).toEqual([
      { orgs: '3', people: String(people.length), links: String(links.length) },
    ]);
    const pairs = await db.query<{ n: number }>(
      'select count(distinct linked_org_id)::int as n from person_org_link group by person_id having count(*) > 1',
    );
    expect(pairs.rows).toEqual(shared.map(() => ({ n: 2 })));
    expect(await main(args, env, clock, logger)).toBe(1);
    expect(await counts()).toEqual(before);
    expect(await checkRlsCoverage(db)).toEqual([]);
    expect(await checkAuditCoverage(db)).toEqual([]);
    const orgs = await db.query<{ id: string }>('select id from org');
    for (const { id } of orgs.rows) {
      await asTenant(db, id, async () => {
        const visible = await db.query(
          'select distinct org_id from org_person',
        );
        expect(visible.rows).toEqual([{ org_id: id }]);
        const events = await db.query(
          'select distinct source,actor_kind,actor_purpose from domain_event',
        );
        expect(events.rows).toEqual([
          {
            source: 'system',
            actor_kind: 'system',
            actor_purpose: 'seed.synthetic',
          },
        ]);
      });
    }
    expect(JSON.stringify(logs.records())).not.toMatch(
      /example\.test|SYNTHETIC-SENSITIVE|postgresql:/,
    );
  },
  90000,
);

dbTest(
  'wrong-role credentials and a missing dump target are refused before the first write',
  async ({ freshDb }) => {
    const { logger } = capture();
    expect(
      await main(args, { DATABASE_URL: freshDb.url('worker') }, clock, logger),
    ).toBe(2);
    expect(
      await main(
        [...args, '--dump', 'unused.dump'],
        { DATABASE_URL: freshDb.url('app') },
        clock,
        logger,
      ),
    ).toBe(2);
    expect(
      (await (await freshDb.app()).query('select 1 from org')).rowCount,
    ).toBe(0);
  },
);

for (const org of [{ slug: 'example-choir' }, { status: 'live' as const }]) {
  dbTest(
    'protects a database with ' +
      ('slug' in org ? 'a non-synthetic slug' : 'a live org'),
    async ({ freshDb }) => {
      await seedSyntheticOrgs(freshDb.appPool(), [
        generateOrg({ seed: 'existing', ...org }),
      ]);
      const db = await freshDb.migrator();
      const rows = async () =>
        (
          await db.query<{ id: string; people: string }>(
            'select id,(select count(*) from person) as people from org order by id',
          )
        ).rows;
      const before = await rows();
      expect(before).toHaveLength(1);
      const { logger } = capture();
      expect(
        await main(args, { DATABASE_URL: freshDb.url('app') }, clock, logger),
      ).toBe(2);
      expect(await rows()).toEqual(before);
    },
    60000,
  );
}

dbTest(
  'an empty database still requires the app login and read committed isolation',
  async ({ freshDb }) => {
    await expect(
      checkDatabase(drizzle(await freshDb.migrator())),
    ).rejects.toBeInstanceOf(SeedRefused);
    const app = await freshDb.app();
    await app.query('begin isolation level repeatable read');
    try {
      await expect(checkDatabase(drizzle(app))).rejects.toBeInstanceOf(
        SeedRefused,
      );
    } finally {
      await app.query('rollback');
    }
  },
);

dbTest(
  'independent command guards overlap and reject changes after preflight',
  async ({ freshDb }) => {
    const first = await freshDb.app();
    const second = await freshDb.app();
    await checkDatabase(drizzle({ client: first }));
    await seedSyntheticOrgs(freshDb.appPool(), [
      generateOrg({ seed: 'overlap' }),
    ]);
    await first.query('begin');
    await second.query('begin');
    try {
      await second.query("set local lock_timeout = '2s'");
      await checkDatabase(drizzle({ client: first }), true);
      await checkDatabase(drizzle({ client: second }), true);
      const migrator = await freshDb.migrator();
      await expect(
        migrator.query('select id from public.org for update nowait'),
      ).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await first.query('rollback');
      await second.query('rollback');
    }
    await seedSyntheticOrgs(freshDb.appPool(), [
      generateOrg({ seed: 'changed', slug: 'example-choir' }),
    ]);
    await expect(
      checkDatabase(drizzle({ client: first }), true),
    ).rejects.toThrow('Synthetic seed target refused');
  },
  60000,
);
