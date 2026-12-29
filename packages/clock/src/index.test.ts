import { execFileSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { FixedClock, SystemClock, Temporal, timeContext } from './index.js';

const NEW_YORK = 'America/New_York';

describe('FixedClock', () => {
  test('always returns its instant', () => {
    const instant = Temporal.Instant.from('2026-10-11T23:30:00Z');
    const clock = new FixedClock(instant);
    expect(clock.now()).toBe(instant);
    expect(clock.now()).toBe(instant);
  });

  test('its instant converts to a zoned date-time in different zones', () => {
    const clock = new FixedClock(Temporal.Instant.from('2026-10-11T23:30:00Z'));
    expect(clock.now().toZonedDateTimeISO(NEW_YORK).toString()).toBe(
      '2026-10-11T19:30:00-04:00[America/New_York]',
    );
    expect(clock.now().toZonedDateTimeISO('Europe/London').toString()).toBe(
      '2026-10-12T00:30:00+01:00[Europe/London]',
    );
  });
});

describe('SystemClock', () => {
  test('reads the current time', () => {
    const before = Temporal.Now.instant();
    const now = new SystemClock().now();
    const after = Temporal.Now.instant();
    expect(Temporal.Instant.compare(before, now)).toBeLessThanOrEqual(0);
    expect(Temporal.Instant.compare(now, after)).toBeLessThanOrEqual(0);
  });
});

describe('Temporal re-export', () => {
  test('is the native Temporal when the runtime has one', () => {
    expect((globalThis as { Temporal?: unknown }).Temporal).toBeDefined();
    expect(Temporal).toBe((globalThis as { Temporal?: unknown }).Temporal);
  });

  test('falls back to the polyfill when the runtime has none', () => {
    const script = `
      delete globalThis.Temporal;
      const { Temporal } = await import('./src/index.ts');
      const zdt = Temporal.PlainDate.from('2026-03-08').toZonedDateTime({ timeZone: '${NEW_YORK}', plainTime: '19:00' });
      console.log(JSON.stringify({ global: typeof globalThis.Temporal, zdt: zdt.toString() }));
    `;
    const output = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cwd: new URL('..', import.meta.url),
        encoding: 'utf8',
      },
    );
    expect(JSON.parse(output)).toEqual({
      global: 'undefined',
      zdt: '2026-03-08T19:00:00-04:00[America/New_York]',
    });
  });
});

describe('a weekly 7 PM event in America/New_York', () => {
  // 2026 DST starts 2026-03-08 and ends 2026-11-01.
  test.each([
    {
      transition: 'DST start',
      before: { date: '2026-03-01', utc: '2026-03-02T00:00:00Z' },
      after: { date: '2026-03-08', utc: '2026-03-08T23:00:00Z' },
      hours: 167,
    },
    {
      transition: 'DST end',
      before: { date: '2026-10-25', utc: '2026-10-25T23:00:00Z' },
      after: { date: '2026-11-01', utc: '2026-11-02T00:00:00Z' },
      hours: 169,
    },
  ])('stays at 7 PM local across $transition', ({ before, after, hours }) => {
    const first = Temporal.PlainDate.from(before.date).toZonedDateTime({
      timeZone: NEW_YORK,
      plainTime: '19:00',
    });
    const next = first.add({ weeks: 1 });

    expect(next.toPlainDate().toString()).toBe(after.date);
    expect(next.toPlainTime().toString()).toBe('19:00:00');
    expect(first.toInstant().toString()).toBe(before.utc);
    expect(next.toInstant().toString()).toBe(after.utc);
    expect(first.until(next, { largestUnit: 'hours' }).hours).toBe(hours);

    // Stored as a UTC instant plus the zone (ADR-025), it reads back as 7 PM.
    const stored = Temporal.Instant.from(next.toInstant().toString());
    expect(stored.toZonedDateTimeISO(NEW_YORK).toPlainTime().toString()).toBe(
      '19:00:00',
    );
  });
});

test('timeContext only pins domain time while traveling', () => {
  const instant = Temporal.Instant.from('2026-03-03T23:30:00.000001Z');
  let seconds = 0;
  const wall = { now: () => instant.add({ seconds: ++seconds }) };
  const live = timeContext(wall, null);
  expect(live.timeTravel).toBeNull();
  expect(live.clock).toBe(wall);
  const past = timeContext(wall, { instant });
  expect(past.wallClock).toBe(wall);
  for (const elapsed of [1, 2]) {
    expect(past.wallClock.now().since(instant).seconds).toBe(elapsed);
    expect(past.clock.now()).toBe(instant);
  }
});
