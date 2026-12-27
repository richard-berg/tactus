import { ChoirGeniusAccount } from '@tactus/domain';
import { generateOrg, type SyntheticOrg } from '@tactus/synthetic';
import { expect, test } from 'vitest';
import { ACCOUNTS, fakeCg, LOGIN, LOGOUT } from './fixtures/fake-cg.ts';
import {
  renderChoirGeniusAccounts,
  type FakeCgAccounts,
} from './fixtures/render.ts';
import { fetchAccounts } from './index.ts';

interface CatalogWrite {
  kind: string;
  record: unknown;
}

function required<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error('Missing synthetic test fixture');
  }

  return value;
}

async function runFetch(org: SyntheticOrg) {
  const rendered = renderChoirGeniusAccounts(org);
  const fake = fakeCg({ override: rendered.override });

  const accounts: ChoirGeniusAccount[] = [];
  const catalogs: CatalogWrite[] = [];
  const progress: unknown[] = [];

  const out: Parameters<typeof fetchAccounts>[1] = {
    write(kind, record) {
      if (kind === 'choirgenius.account') {
        const parsed = ChoirGeniusAccount.parse(record);

        expect(parsed).toStrictEqual(record);
        accounts.push(parsed);
      } else {
        catalogs.push({ kind, record });
      }

      return Promise.resolve();
    },
  };

  await fetchAccounts(
    {
      ...fake.ctx,
      progress(update) {
        progress.push(update);
      },
    },
    out,
  );

  return { rendered, fake, accounts, catalogs, progress };
}

function expectedCatalogWrites(rendered: FakeCgAccounts): CatalogWrite[] {
  const expected: CatalogWrite[] = [];

  function add(
    kind: string,
    term: { value: number; label: string },
    accountCount: number,
  ): void {
    // The requested fetch contract persists externalId on each term.
    expected.push({
      kind,
      record: {
        externalId: String(term.value),
        name: term.label,
        accountCount,
      },
    });
  }

  for (const term of rendered.catalogs.label) {
    add(
      'choirgenius.label',
      term,
      rendered.rows.filter((row) =>
        row.label.some((entry) => entry.value === term.value),
      ).length,
    );
  }

  for (const term of rendered.catalogs.subgroup) {
    add(
      'choirgenius.subgroup',
      term,
      rendered.rows.filter((row) =>
        row.subgroup.some((entry) => entry.value === term.value),
      ).length,
    );
  }

  for (const term of rendered.catalogs.voice_part) {
    add(
      'choirgenius.voice_part',
      term,
      rendered.rows.filter((row) => row.voice_part === term.label).length,
    );
  }

  const roles = new Map<number, { value: number; label: string }>();

  for (const row of rendered.rows) {
    for (const role of row.roles) roles.set(role.value, role);
  }

  for (const role of roles.values()) {
    add(
      'choirgenius.role',
      role,
      rendered.rows.filter((row) =>
        row.roles.some((entry) => entry.value === role.value),
      ).length,
    );
  }

  return expected;
}

test('tiny synthetic org round-trips every linked person and catalog term', async () => {
  const org = generateOrg({ seed: 'cg-accounts', shape: 'tiny' });
  const { rendered, fake, accounts, catalogs, progress } = await runFetch(org);

  const linked = org.rows.orgPerson.filter(
    (person) => person.personId !== null,
  );

  expect(linked.length).toBeGreaterThan(0);
  expect(linked.length).toBeLessThan(org.rows.orgPerson.length);
  expect(rendered.rows).toHaveLength(linked.length);
  expect(accounts).toHaveLength(linked.length);

  const byId = new Map(accounts.map((account) => [account.accountId, account]));
  const wireById = new Map(rendered.rows.map((row) => [row.uid, row]));

  expect(byId.size).toBe(linked.length);
  expect(wireById.size).toBe(linked.length);

  for (const [index, person] of org.rows.orgPerson.entries()) {
    const uid = String(910001 + index);

    if (person.personId === null) {
      expect(byId.has(uid)).toBe(false);
      expect(wireById.has(uid)).toBe(false);
      expect(fake.requests(`/user/${uid}`)).toHaveLength(0);
      continue;
    }

    const wire = required(wireById.get(uid));
    const account = required(byId.get(uid));

    expect(account).toStrictEqual({
      accountId: uid,
      displayName: [person.givenName, person.familyName]
        .filter(Boolean)
        .join(' '),
      ...(person.givenName ? { givenName: person.givenName } : {}),
      ...(person.familyName ? { familyName: person.familyName } : {}),
      ...(person.preferredName ? { nickname: person.preferredName } : {}),
      ...(person.pronouns ? { pronouns: person.pronouns } : {}),
      emails: person.email ? [person.email] : [],
      phones: person.phone ? [person.phone] : [],
      ...(person.birthday ? { birthday: person.birthday.toString() } : {}),
      ...(wire.voice_part ? { voicePart: wire.voice_part } : {}),
      roles: wire.roles.map((entry) => entry.label),
      labels: wire.label.map((entry) => entry.label),
      subgroups: wire.subgroup.map((entry) => entry.label),
      status: 'Active',
    });

    expect(fake.requests(`/user/${uid}`)).toHaveLength(1);
  }

  function accountFor(orgPersonId: string): ChoirGeniusAccount {
    const index = org.rows.orgPerson.findIndex(
      (person) => person.id === orgPersonId,
    );

    if (index < 0) throw new Error('Missing synthetic person');

    return required(byId.get(String(910001 + index)));
  }

  expect(accountFor(org.handles.admin).roles).toContain('org_admin');
  expect(accountFor(org.handles.admin)).not.toHaveProperty('voicePart');
  expect(accountFor(org.handles.member).roles).toEqual(['member']);
  expect(accountFor(org.handles.member).voicePart).toBeTruthy();

  expect(accountFor(org.handles.sectionLeader).subgroups).toContain(
    'Section Leader',
  );

  const alum = required(
    org.rows.orgPerson.find((person) => person.id === org.handles.alum),
  );

  if (alum.personId !== null) {
    expect(accountFor(alum.id).roles).toEqual([]);
    expect(accountFor(alum.id)).not.toHaveProperty('voicePart');
  }

  expect(rendered.catalogs.label.map((term) => term.label)).toEqual(
    org.rows.personGroup.map((group) => group.name),
  );

  expect(rendered.catalogs.subgroup.map((term) => term.label)).toEqual(
    org.rows.position.map((position) => position.name),
  );

  expect(rendered.catalogs.voice_part.map((term) => term.label)).toEqual(
    org.rows.section
      .filter((section) => section.parentSectionId !== null)
      .map((section) => section.name),
  );

  const expected = expectedCatalogWrites(rendered);

  expect(catalogs).toHaveLength(expected.length);
  expect(catalogs).toEqual(expect.arrayContaining(expected));

  expect(fake.loginAttempts).toBe(1);
  expect(fake.requests(LOGIN).map((call) => call.method)).toEqual([
    'GET',
    'POST',
  ]);
  expect(fake.requests(LOGOUT)).toHaveLength(1);
  expect(fake.requests(ACCOUNTS)).toHaveLength(1);

  expect(progress).toStrictEqual([
    { phase: 'cg.accounts', done: linked.length, total: linked.length },
  ]);
});

test('a professional choir exports its cover list separately from the regular voices', async () => {
  const org = generateOrg({ seed: 'cover-list', shape: 'professional' });
  const { accounts } = await runFetch(org);
  const covers = accounts.filter((a) => a.labels.includes('Substitutes'));
  expect(covers).toHaveLength(24);
  expect(covers.every((a) => a.voicePart === undefined)).toBe(true);
  expect(accounts.filter((a) => a.voicePart !== undefined)).toHaveLength(12);
});

function scaledOrg(): SyntheticOrg {
  const seed = 'cg-accounts-1234';
  const tiny = generateOrg({ seed, shape: 'tiny' }).shape;

  // Keep the event and roster workload small. Measure the generated linked
  // population before adjusting the number of fully linked non-singers.
  // This also accounts for people added by later generation stages.
  const shape = {
    ...tiny,
    activeMembers: 240,
    nonSingers: 2,
    linkedRate: 1,
  };

  const baseline = generateOrg({ seed, shape });
  const linked = baseline.rows.orgPerson.filter(
    (person) => person.personId !== null,
  ).length;

  const nonSingers = shape.nonSingers + 1234 - linked;

  if (nonSingers < shape.admins || nonSingers > 1000) {
    throw new Error('Scaled synthetic population exceeds shape bounds');
  }

  return generateOrg({
    seed,
    shape: { ...shape, nonSingers },
  });
}

test('1,234 linked accounts are scanned across 13 pages before catalogs and profiles', async () => {
  const org = scaledOrg();

  const linked = org.rows.orgPerson.filter(
    (person) => person.personId !== null,
  );

  expect(linked).toHaveLength(1234);

  const { rendered, fake, accounts, catalogs, progress } = await runFetch(org);

  expect(rendered.rows).toHaveLength(1234);
  expect(accounts).toHaveLength(1234);

  const actualIds = accounts.map((account) => account.accountId);
  const expectedIds = org.rows.orgPerson.flatMap((person, index) =>
    person.personId === null ? [] : [String(910001 + index)],
  );

  expect(new Set(actualIds).size).toBe(1234);
  expect(new Set(actualIds)).toEqual(new Set(expectedIds));

  expect(new Set(accounts.flatMap((account) => account.emails))).toEqual(
    new Set(linked.flatMap((person) => (person.email ? [person.email] : []))),
  );

  const pages = fake.requests(ACCOUNTS);

  expect(pages).toHaveLength(13);

  for (const [index, request] of pages.entries()) {
    const fields = new URLSearchParams(request.body);

    expect(request.method).toBe('POST');
    expect(fields.get('class')).toBe('AccountAccessTable');
    expect(fields.get('search[value]')).toBe('status="@any"');
    expect(fields.get('length')).toBe('100');
    expect(fields.get('start')).toBe(String(index * 100));
  }

  expect(progress).toStrictEqual(
    Array.from({ length: 13 }, (_, index) => ({
      phase: 'cg.accounts',
      done: Math.min((index + 1) * 100, 1234),
      total: 1234,
    })),
  );

  const paths = fake.calls.map((call) => call.url.pathname);
  const indexPath = '/settings/vocabs';
  const catalogPaths = [
    '/settings/vocabs/label',
    '/settings/vocabs/subgroup',
    '/settings/vocabs/voice_part',
  ];

  expect(fake.requests(indexPath)).toHaveLength(1);
  expect(paths.lastIndexOf(ACCOUNTS)).toBeLessThan(paths.indexOf(indexPath));

  const firstProfile = paths.findIndex((path) => /^\/user\/\d+$/u.test(path));

  expect(firstProfile).toBeGreaterThan(0);

  for (const path of catalogPaths) {
    expect(fake.requests(path)).toHaveLength(1);
    expect(paths.indexOf(path)).toBeGreaterThan(paths.indexOf(indexPath));
    expect(paths.indexOf(path)).toBeLessThan(firstProfile);
  }

  const profilePaths = paths.filter((path) => /^\/user\/\d+$/u.test(path));

  expect(profilePaths).toHaveLength(1234);
  expect(new Set(profilePaths)).toEqual(
    new Set(expectedIds.map((uid) => `/user/${uid}`)),
  );

  const expected = expectedCatalogWrites(rendered);

  expect(catalogs).toHaveLength(expected.length);
  expect(catalogs).toEqual(expect.arrayContaining(expected));

  expect(fake.loginAttempts).toBe(1);
  expect(fake.maximumActive).toBe(1);
  expect(fake.requests(LOGOUT)).toHaveLength(1);
  expect(paths.at(-1)).toBe(LOGOUT);
}, 30_000);

function controlledScan(
  pages: { count: number; rows: number[] }[],
  cancel = false,
) {
  const fixture = renderChoirGeniusAccounts(
    generateOrg({ seed: 'scan', shape: 'tiny' }),
  );
  const writes: string[] = [];
  let i = 0;
  const fake = fakeCg({
    override(request, response) {
      if (request.url.pathname !== ACCOUNTS)
        return fixture.override(request, response);
      const page = required(pages[i++]);
      const draw = Number(new URLSearchParams(request.body).get('draw'));
      return Response.json({
        draw,
        recordsTotal: String(page.count),
        recordsFiltered: String(page.count),
        data: page.rows.map((index) => required(fixture.rows[index])),
      });
    },
  });
  const run = () =>
    fetchAccounts(
      {
        ...fake.ctx,
        progress() {
          if (cancel) fake.controller.abort();
        },
      },
      {
        write(kind, record) {
          if (kind === 'choirgenius.account')
            writes.push(ChoirGeniusAccount.parse(record).accountId);
          return Promise.resolve();
        },
      },
    );
  return { run, writes, fake, fixture };
}
test('restarts a drifting scan once without duplicating accounts', async () => {
  const scan = controlledScan([
    { count: 3, rows: [0] },
    { count: 2, rows: [1] },
    { count: 2, rows: [1, 2] },
  ]);
  await scan.run();
  expect(scan.writes).toEqual(
    scan.fixture.rows.slice(1, 3).map((row) => row.uid),
  );
  expect(
    scan.fake
      .requests(ACCOUNTS)
      .map((call) => new URLSearchParams(call.body).get('start')),
  ).toEqual(['0', '1', '0']);
});
test.each([
  {
    name: 'second drift',
    pages: [
      { count: 5, rows: [0] },
      { count: 4, rows: [1] },
      { count: 4, rows: [0] },
      { count: 3, rows: [1] },
    ],
  },
  {
    name: 'duplicate across pages',
    pages: [
      { count: 2, rows: [0] },
      { count: 2, rows: [0] },
    ],
  },
  {
    name: 'empty early',
    pages: [
      { count: 2, rows: [0] },
      { count: 2, rows: [] },
    ],
  },
  { name: 'too many pages', pages: [{ count: 20001, rows: [0] }] },
])('rejects $name before publishing partial results', async ({ pages }) => {
  const scan = controlledScan(pages);
  await expect(scan.run()).rejects.toMatchObject({
    code: 'unexpected_response',
  });
  expect(scan.writes).toEqual([]);
  expect(scan.fake.requests(LOGOUT)).toHaveLength(1);
});
test('aborting between pages does not request another page', async () => {
  const scan = controlledScan([{ count: 2, rows: [0] }], true);
  await expect(scan.run()).rejects.toMatchObject({ code: 'cancelled' });
  expect(scan.fake.requests(ACCOUNTS)).toHaveLength(1);
  expect(scan.writes).toEqual([]);
});

test('a shrinking total can return an empty page beyond the new end', async () => {
  const scan = controlledScan([
    { count: 2, rows: [0] },
    { count: 1, rows: [] },
    { count: 1, rows: [0] },
  ]);
  await scan.run();
  expect(scan.writes).toEqual([required(scan.fixture.rows[0]).uid]);
  expect(scan.fake.requests(ACCOUNTS)).toHaveLength(3);
});
