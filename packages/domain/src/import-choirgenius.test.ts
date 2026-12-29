import { expect, test } from 'vitest';
import {
  ChoirGeniusAccount,
  ChoirGeniusCatalogRecord,
  ChoirGeniusConfig,
  ChoirGeniusCredentials,
  ChoirGeniusRecords,
  sameChoirGeniusSite,
} from './import-choirgenius.ts';

const config = {
  baseUrl: 'https://example-choir.choirgenius.com',
  historyFrom: '2024-02-29',
};

const account = {
  accountId: '910001',
  displayName: 'Example Person',
  emails: [],
  phones: [],
  roles: [],
  labels: [],
  subgroups: [],
};

test('config accepts the tenant origin with an optional trailing slash', () => {
  expect(ChoirGeniusConfig.parse(config)).toEqual(config);

  expect(
    ChoirGeniusConfig.safeParse({
      ...config,
      baseUrl: 'https://example-choir.choirgenius.com/',
    }).success,
  ).toBe(true);
});

test('credential destinations compare the registered site regardless of history or trailing slash', () => {
  expect(sameChoirGeniusSite(config, config)).toBe(true);
  expect(
    sameChoirGeniusSite(config, {
      baseUrl: config.baseUrl + '/',
      historyFrom: '2025-01-01',
    }),
  ).toBe(true);
  expect(
    sameChoirGeniusSite(config, { baseUrl: 'https://other.choirgenius.com' }),
  ).toBe(false);
  expect(sameChoirGeniusSite(config, {})).toBe(false);
});

test.each([
  'http://example.choirgenius.com',
  'https://example.test',
  'https://choirgenius.com',
  'https://example.choirgenius.com.evil.test',
  'https://user@example.choirgenius.com',
  'https://example.choirgenius.com:443',
  'https://example.choirgenius.com/path',
  'https://example.choirgenius.com/?query=1',
  'https://127.0.0.1',
  'https://еxample.choirgenius.com',
  'https://-example.choirgenius.com',
  'https://example-.choirgenius.com',
  'https://a.b.choirgenius.com',
])('config rejects an invalid origin %s', (baseUrl) => {
  expect(ChoirGeniusConfig.safeParse({ ...config, baseUrl }).success).toBe(
    false,
  );
});

test('history and birthday use canonical calendar-date validation', () => {
  expect(
    ChoirGeniusConfig.safeParse({
      ...config,
      historyFrom: '2023-02-29',
    }).success,
  ).toBe(false);

  expect(
    ChoirGeniusAccount.safeParse({
      ...account,
      birthday: '2024-02-29',
    }).success,
  ).toBe(true);

  for (const birthday of ['02-29', '2023-02-29', '2024-02-30']) {
    expect(ChoirGeniusAccount.safeParse({ ...account, birthday }).success).toBe(
      false,
    );
  }
});

test('credentials preserve supplied characters and enforce length limits', () => {
  const credentials = {
    username: 'synthetic',
    password: '  synthetic password  ',
  };

  expect(ChoirGeniusCredentials.parse(credentials)).toEqual(credentials);

  for (const invalid of [
    { ...credentials, username: '' },
    { ...credentials, password: '' },
    { ...credentials, username: 'x'.repeat(255) },
    { ...credentials, password: 'x'.repeat(1025) },
    { ...credentials, extra: true },
  ]) {
    expect(ChoirGeniusCredentials.safeParse(invalid).success).toBe(false);
  }
});

test('account and address schemas reject undeclared snapshot fields', () => {
  expect(ChoirGeniusAccount.parse(account)).toEqual(account);

  expect(
    ChoirGeniusAccount.safeParse({
      ...account,
      medical: 'synthetic',
    }).success,
  ).toBe(false);

  expect(
    ChoirGeniusAccount.safeParse({
      ...account,
      address: { lines: [], emergency: 'synthetic' },
    }).success,
  ).toBe(false);
});

test('record schemas normalize text and reject blank required values', () => {
  expect(
    ChoirGeniusAccount.parse({
      ...account,
      displayName: '  Cafe\u0301 Example ',
    }).displayName,
  ).toBe('Café Example');

  expect(
    ChoirGeniusAccount.safeParse({
      ...account,
      displayName: '  ',
    }).success,
  ).toBe(false);
});

test('account snapshots trim email spelling without converting the Kelvin sign to ASCII', () => {
  expect(
    ChoirGeniusAccount.parse({
      ...account,
      displayName: ' \u212Aate Example ',
      emails: [' \u212Aate@example.test ', 'Kate@example.test'],
    }),
  ).toMatchObject({
    displayName: 'Kate Example',
    emails: ['\u212Aate@example.test', 'Kate@example.test'],
  });
  expect(
    ChoirGeniusAccount.safeParse({ ...account, emails: ['  '] }).success,
  ).toBe(false);
});

test('all ten snapshot kinds have strict schemas', () => {
  expect(Object.keys(ChoirGeniusRecords)).toEqual([
    'choirgenius.account',
    'choirgenius.label',
    'choirgenius.subgroup',
    'choirgenius.role',
    'choirgenius.voice_part',
    'choirgenius.event_type',
    'choirgenius.event',
    'choirgenius.grid_row',
    'choirgenius.attendance',
    'choirgenius.forecast',
  ]);

  expect(
    ChoirGeniusCatalogRecord.parse({
      externalId: '42',
      name: 'Example',
      accountCount: 0,
    }),
  ).toEqual({ externalId: '42', name: 'Example', accountCount: 0 });
  expect(
    ChoirGeniusCatalogRecord.safeParse({ name: 'Example', accountCount: 0 })
      .success,
  ).toBe(false);

  for (const accountCount of [-1, 0.5, '1']) {
    expect(
      ChoirGeniusCatalogRecord.safeParse({
        externalId: '42',
        name: 'Example',
        accountCount,
      }).success,
    ).toBe(false);
  }

  expect(
    ChoirGeniusCatalogRecord.safeParse({
      externalId: '42',
      name: 'Example',
      accountCount: 1,
      extra: true,
    }).success,
  ).toBe(false);
});
