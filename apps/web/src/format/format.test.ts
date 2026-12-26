import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import {
  formatInstant,
  formatNumber,
  formatPlainDate,
  formatPlainTime,
} from './index.ts';

const at = (iso: string) => new FixedClock(Temporal.Instant.from(iso)).now();

// ICU versions differ on the space before AM and PM in `en`: a plain one or U+202F.
const plain = (text: string) => text.replace(/\u202f/g, ' ');
const NEW_YORK = 'America/New_York';
const LONDON = 'Europe/London';

test.each([
  // New York springs forward at 07:00Z on 2026-03-08 and falls back at 06:00Z on 2026-11-01.
  ['2026-03-08T06:59:00Z', NEW_YORK, `1:59 AM`, '01:59'],
  ['2026-03-08T07:00:00Z', NEW_YORK, `3:00 AM`, '03:00'],
  ['2026-11-01T05:59:00Z', NEW_YORK, `1:59 AM`, '01:59'],
  ['2026-11-01T06:00:00Z', NEW_YORK, `1:00 AM`, '01:00'],
  // London springs forward at 01:00Z on 2026-03-29 and falls back at 01:00Z on 2026-10-25.
  ['2026-03-29T00:59:00Z', LONDON, `12:59 AM`, '00:59'],
  ['2026-03-29T01:00:00Z', LONDON, `2:00 AM`, '02:00'],
  ['2026-10-25T00:59:00Z', LONDON, `1:59 AM`, '01:59'],
  ['2026-10-25T01:00:00Z', LONDON, `1:00 AM`, '01:00'],
])('time of %s in %s', (iso, timeZone, en, de) => {
  const options = { timeZone, style: 'time' } as const;
  expect(plain(formatInstant(at(iso), { ...options, locale: 'en' }))).toBe(en);
  expect(plain(formatInstant(at(iso), { ...options, locale: 'de' }))).toBe(de);
});

test('date and dateTime use the given time zone, not UTC', () => {
  const instant = at('2026-03-08T03:30:00Z');
  const ny = { timeZone: NEW_YORK } as const;
  expect(
    plain(formatInstant(instant, { ...ny, locale: 'en', style: 'date' })),
  ).toBe('Mar 7, 2026');
  expect(
    plain(formatInstant(instant, { ...ny, locale: 'de', style: 'date' })),
  ).toBe('07.03.2026');
  expect(
    plain(formatInstant(instant, { ...ny, locale: 'en', style: 'dateTime' })),
  ).toBe(`Mar 7, 2026, 10:30 PM`);
  expect(
    plain(
      formatInstant(instant, {
        timeZone: LONDON,
        locale: 'de',
        style: 'dateTime',
      }),
    ),
  ).toBe('08.03.2026, 03:30');
});

test('formatPlainDate', () => {
  const date = Temporal.PlainDate.from('2026-12-23');
  expect(formatPlainDate(date, { locale: 'en' })).toBe('Dec 23, 2026');
  expect(formatPlainDate(date, { locale: 'de' })).toBe('23.12.2026');
});

test('formatPlainTime', () => {
  const time = Temporal.PlainTime.from('19:30');
  expect(plain(formatPlainTime(time, { locale: 'en' }))).toBe(`7:30 PM`);
  expect(plain(formatPlainTime(time, { locale: 'de' }))).toBe('19:30');
});

test('formatNumber takes numbers and exact decimal strings', () => {
  expect(formatNumber(1234567.5, { locale: 'en' })).toBe('1,234,567.5');
  expect(formatNumber(1234567.5, { locale: 'de' })).toBe('1.234.567,5');
  expect(formatNumber('0.50', { locale: 'de' })).toBe('0,5');
});

test.each([
  ['666.99333', '666.99333', '666,99333'],
  ['0.0625', '0.0625', '0,0625'],
  ['0.00001', '0.00001', '0,00001'],
  ['1234.50000', '1,234.5', '1.234,5'],
  // Converting to a number would change the final digit to 2.
  ['80000000000.00001', '80,000,000,000.00001', '80.000.000.000,00001'],
] as const)('formatNumber preserves the exact decimal %s', (value, en, de) => {
  expect(formatNumber(value, { locale: 'en' })).toBe(en);
  expect(formatNumber(value, { locale: 'de' })).toBe(de);
});
