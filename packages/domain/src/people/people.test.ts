import { describe, expect, test } from 'vitest';
import type { z } from 'zod';
import {
  displayName,
  IanaTimeZone,
  LocaleTag,
  OrgSlug,
  PostalAddress,
  ProfileFields,
  ProfileFieldsPatch,
} from './index.ts';

describe('displayName', () => {
  test('prefers the chosen name even when a family name is present', () => {
    expect(
      displayName({
        givenName: 'Joanne',
        preferredName: 'Jo',
        familyName: 'Lee',
      }),
    ).toBe('Jo');
  });

  test('uses the full name for blank preferences and skips absent fields', () => {
    expect(
      displayName(
        ProfileFields.parse({
          givenName: 'Joanne',
          preferredName: ' ',
          familyName: 'Lee',
        }),
      ),
    ).toBe('Joanne Lee');
    expect(
      displayName({
        givenName: 'Joanne',
        preferredName: null,
        familyName: null,
      }),
    ).toBe('Joanne');
    expect(displayName({ givenName: 'Joanne' })).toBe('Joanne');
  });
});

const ok = (schema: z.ZodType, value: unknown) => {
  expect(schema.safeParse(value).success, JSON.stringify(value)).toBe(true);
};
const bad = (schema: z.ZodType, value: unknown) => {
  expect(schema.safeParse(value).success, JSON.stringify(value)).toBe(false);
};

describe('OrgSlug', () => {
  test.each(['cantori', 'a1b', 'new-york-choir', 'a'.repeat(40)])(
    'accepts %s',
    (slug) => {
      ok(OrgSlug, slug);
    },
  );
  test.each(['ab', 'a'.repeat(41), '-ab', 'ab-', 'a--b', 'ABC', 'a_b', ''])(
    'rejects %j',
    (slug) => {
      bad(OrgSlug, slug);
    },
  );
});

describe('IanaTimeZone', () => {
  test.each(['America/New_York', 'UTC', 'Asia/Kolkata', 'Europe/London'])(
    'accepts %s',
    (zone) => {
      ok(IanaTimeZone, zone);
    },
  );
  test.each(['EST5EDT+1', '+05:00', '-05:00', 'America/Nowhere', ''])(
    'rejects %j',
    (zone) => {
      bad(IanaTimeZone, zone);
    },
  );
});

describe('LocaleTag', () => {
  test('accepts en and en-US, and canonicalizes', () => {
    expect(LocaleTag.parse('en')).toBe('en');
    expect(LocaleTag.parse('en-US')).toBe('en-US');
    expect(LocaleTag.parse('EN-us')).toBe('en-US');
  });
  test.each(['en_US!', '', 'x'.repeat(65)])('rejects %j', (tag) => {
    bad(LocaleTag, tag);
  });
});

describe('PostalAddress', () => {
  test('takes 1 to 4 lines and an upper-case alpha-2 country', () => {
    ok(PostalAddress, { lines: ['1 Main St'], country: 'US' });
    ok(PostalAddress, {
      lines: ['a', 'b', 'c', 'd'],
      locality: 'New York',
      region: 'NY',
      postalCode: '10001',
      country: 'US',
    });
    bad(PostalAddress, { lines: [], country: 'US' });
    bad(PostalAddress, { lines: ['a', 'b', 'c', 'd', 'e'], country: 'US' });
    bad(PostalAddress, { lines: [''], country: 'US' });
    bad(PostalAddress, { lines: ['a'], country: 'us' });
    bad(PostalAddress, { lines: ['a'], country: 'USA' });
    bad(PostalAddress, { lines: ['a'] });
  });
});

describe('ProfileFields', () => {
  test('needs only givenName, and trims and lower-cases the email', () => {
    expect(ProfileFields.parse({ givenName: ' Ada ' })).toEqual({
      givenName: 'Ada',
    });
    expect(
      ProfileFields.parse({ givenName: 'Ada', email: 'Ada@Example.TEST ' })
        .email,
    ).toBe('ada@example.test');
  });

  test.each([
    ['an empty givenName', { givenName: '  ' }],
    ['a missing givenName', { givenName: undefined }],
    ['a 101-character givenName', { givenName: 'a'.repeat(101) }],
    ['a 101-character familyName', { familyName: 'a'.repeat(101) }],
    ['a 101-character preferredName', { preferredName: 'a'.repeat(101) }],
    ['41-character pronouns', { pronouns: 'a'.repeat(41) }],
    ['a malformed email', { email: 'not an email' }],
    ['a 255-character email', { email: `${'a'.repeat(243)}@example.test` }],
    ['a phone with letters', { phone: '555-CALL' }],
    ['a phone without digits', { phone: '()' }],
    ['a 41-character phone', { phone: '5'.repeat(41) }],
    ['a non-ISO birthday', { birthday: '1/2/1990' }],
    ['an impossible birthday', { birthday: '2023-02-30' }],
    ['a 2001-character bio', { bio: 'a'.repeat(2001) }],
    ['a malformed address', { address: { lines: [] } }],
  ])('rejects %s', (_, fields) => {
    bad(ProfileFields, { givenName: 'Ada', ...fields });
  });

  test('accepts every field at its limit', () => {
    ok(ProfileFields, {
      givenName: 'a'.repeat(100),
      familyName: 'a'.repeat(100),
      preferredName: 'a'.repeat(100),
      pronouns: 'a'.repeat(40),
      email: `${'a'.repeat(241)}@example.test`,
      phone: '+1 (555) 010-0100.',
      address: { lines: ['1 Main St'], country: 'US' },
      birthday: '2000-02-29',
      bio: 'a'.repeat(2000),
    });
  });
});

describe('ProfileFieldsPatch', () => {
  test('needs at least one field, may clear optional fields, and never givenName', () => {
    bad(ProfileFieldsPatch, {});
    ok(ProfileFieldsPatch, { phone: null });
    ok(ProfileFieldsPatch, { givenName: 'Ada' });
    bad(ProfileFieldsPatch, { givenName: null });
  });
});

describe('error messages never quote the input', () => {
  const CANARY = 'tactus-canary-profile-1f3a9c2b';
  test.each([
    [OrgSlug, `${CANARY}_`],
    [IanaTimeZone, CANARY],
    [LocaleTag, `${CANARY}!`],
    [PostalAddress, { lines: [CANARY.repeat(10)], country: CANARY }],
    [
      ProfileFields,
      {
        givenName: CANARY.repeat(5),
        pronouns: CANARY,
        email: CANARY,
        phone: CANARY,
        birthday: CANARY,
        bio: CANARY.repeat(100),
        address: { lines: [CANARY], country: CANARY },
      },
    ],
    [ProfileFieldsPatch, { email: CANARY, phone: CANARY }],
  ] as const)('%#', (schema, input) => {
    const result = (schema as z.ZodType).safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.error?.issues)).not.toContain(CANARY);
    expect(result.error?.message).not.toContain(CANARY);
  });
});
