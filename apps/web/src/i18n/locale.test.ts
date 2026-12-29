import { describe, expect, test, vi } from 'vitest';
import {
  requestedLocale,
  resolveLocale,
  resolveTimeZone,
  textDirection,
} from './locale.ts';

const supported = ['en', 'de', 'fr'];

describe('resolveLocale', () => {
  test.each([
    ['person over org and browser', 'de', 'fr', ['en'], 'de'],
    ['org over browser', null, 'fr', ['de'], 'fr'],
    ['browser when neither is set', null, null, ['de'], 'de'],
    ['the first supported browser tag', null, null, ['it', 'fr'], 'fr'],
    ['unsupported person falls to org', 'it', 'de', ['fr'], 'de'],
    ['language subtag', null, null, ['en-GB'], 'en'],
    ['person subtag beats org exact', 'de-AT', 'fr', [], 'de'],
    ['case-insensitive tags', 'DE', null, [], 'de'],
    ['empty strings', '', '', [''], 'en'],
    ['malformed tags', '!!', '-', ['_'], 'en'],
    ['unsupported everywhere', 'it', 'ja', ['ko'], 'en'],
    ['nothing at all', undefined, undefined, [], 'en'],
  ])('%s', (_name, person, org, browser, expected) => {
    expect(
      resolveLocale({
        ...(person === undefined ? {} : { person }),
        ...(org === undefined ? {} : { org }),
        browser,
        supported,
      }),
    ).toBe(expected);
  });

  test('en-XA only when it is supported', () => {
    const browser = ['en-XA'];
    expect(resolveLocale({ browser, supported: ['en'] })).toBe('en');
    expect(resolveLocale({ browser, supported: ['en', 'en-XA'] })).toBe(
      'en-XA',
    );
    expect(resolveLocale({ browser: ['en'], supported: ['en-XA', 'en'] })).toBe(
      'en',
    );
  });
});

test('an explicit display zone overrides the device zone', () => {
  const options = Intl.DateTimeFormat().resolvedOptions();
  const device = vi
    .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
    .mockReturnValue({ ...options, timeZone: 'America/New_York' });
  try {
    expect(resolveTimeZone('Europe/London')).toBe('Europe/London');
    expect(resolveTimeZone(null)).toBe('America/New_York');
    expect(resolveTimeZone()).toBe('America/New_York');
  } finally {
    device.mockRestore();
  }
});

describe('?locale=', () => {
  test('overrides only in builds that support en-XA', () => {
    expect(requestedLocale('?locale=en-XA', ['en', 'en-XA'])).toBe('en-XA');
    expect(requestedLocale('?locale=en-XA', ['en'])).toBeUndefined();
    expect(requestedLocale('?locale=it', ['en', 'en-XA'])).toBeUndefined();
    expect(requestedLocale('', ['en', 'en-XA'])).toBeUndefined();
  });
});

test('textDirection covers right-to-left locales', () => {
  expect(textDirection('en')).toBe('ltr');
  expect(textDirection('en-XA')).toBe('ltr');
  expect(textDirection('ar')).toBe('rtl');
});
