import { FixedClock, Temporal } from '@tactus/clock';
import { expect, test } from 'vitest';
import {
  eventTimeContext,
  formatInstant,
  formatEventTime,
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

test('event time shows the repeated hour and the viewer’s calendar date after midnight', () => {
  const eventDate = Temporal.PlainDate.from('2026-11-01');
  const options = {
    locale: 'en-US',
    eventDate,
    timeZone: NEW_YORK,
    showZone: true,
  };
  expect(plain(formatEventTime(at('2026-11-01T05:30:00Z'), options))).toBe(
    '1:30 AM EDT',
  );
  expect(plain(formatEventTime(at('2026-11-01T06:30:00Z'), options))).toBe(
    '1:30 AM EST',
  );
  expect(
    plain(
      formatEventTime(at('2026-11-02T00:30:00Z'), {
        ...options,
        timeZone: LONDON,
        showZone: false,
      }),
    ),
  ).toBe('Nov 2, 2026, 12:30 AM');
});

test('zone aliases share one display, while distinct zones with matching offsets show both', () => {
  const start = at('2026-11-01T05:45:00Z');
  expect(eventTimeContext(start, 'US/Eastern', NEW_YORK).showViewer).toBe(
    false,
  );
  expect(eventTimeContext(start, NEW_YORK, 'America/Toronto').showViewer).toBe(
    true,
  );
});

test('a London rehearsal across the New York fallback disambiguates both viewer times and the call', () => {
  const start = at('2026-11-01T05:45:00Z');
  const { date, showViewer } = eventTimeContext(start, LONDON, NEW_YORK);
  expect(showViewer).toBe(true);
  const viewer = (instant: Temporal.Instant) =>
    plain(
      formatEventTime(instant, {
        locale: 'en-US',
        eventDate: date,
        timeZone: NEW_YORK,
        showZone: false,
      }),
    );
  expect(viewer(at('2026-11-01T05:30:00Z'))).toBe('1:30 AM GMT-4');
  expect(viewer(start)).toBe('1:45 AM GMT-4');
  expect(viewer(at('2026-11-01T06:15:00Z'))).toBe('1:15 AM GMT-5');
  expect(viewer(at('2026-11-01T07:15:00Z'))).toBe('2:15 AM');
});
