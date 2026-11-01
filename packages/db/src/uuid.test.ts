import { FixedClock, Temporal } from '@tactus/clock';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { uuidv7 } from './uuid.ts';

const MAX = 2 ** 48 - 1;
const clockAt = (ms: number) =>
  new FixedClock(Temporal.Instant.fromEpochMilliseconds(ms));

// A synthetic instant with microseconds, which the 48-bit millisecond timestamp drops.
const IN_2026 = new FixedClock(
  Temporal.Instant.from('2026-10-31T12:34:56.789123Z'),
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const timestampOf = (id: string) =>
  Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('uuidv7()', () => {
  test('is a lowercase RFC 9562 version 7 UUID led by the clock’s milliseconds', () => {
    const id = uuidv7(IN_2026);
    expect(id).toMatch(UUID);
    expect(id[14]).toBe('7');
    expect(Number.parseInt(id.charAt(19), 16) >> 2).toBe(0b10);
    expect(timestampOf(id)).toBe(IN_2026.now().epochMilliseconds);
  });

  test('ten thousand IDs from one fixed millisecond are distinct', () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => uuidv7(IN_2026)));
    expect(ids.size).toBe(10_000);
  });

  test('encodes the 48-bit boundaries and throws outside them', () => {
    expect(uuidv7(clockAt(0))).toMatch(/^00000000-0000-7/);
    expect(timestampOf(uuidv7(clockAt(MAX)))).toBe(MAX);
    expect(uuidv7(clockAt(MAX))).toMatch(/^ffffffff-ffff-7/);
    expect(() => uuidv7(clockAt(-1))).toThrow(RangeError);
    expect(() => uuidv7(clockAt(MAX + 1))).toThrow(RangeError);
  });

  test('fills the 74 non-version, non-variant bits from crypto.getRandomValues', () => {
    const mathRandom = vi.spyOn(Math, 'random');
    const fillWith =
      (byte: number) => (array: ArrayBufferView<ArrayBuffer>) => {
        if (array instanceof Uint8Array) array.fill(byte);
        return array;
      };
    const random = vi
      .spyOn(crypto, 'getRandomValues')
      .mockImplementation(fillWith(0xff));
    expect(uuidv7(clockAt(0))).toBe('00000000-0000-7fff-bfff-ffffffffffff');
    expect(random).toHaveBeenCalledTimes(1);
    expect(random.mock.calls[0]?.[0]).toHaveLength(10);

    random.mockImplementation(fillWith(0));
    expect(uuidv7(clockAt(MAX))).toBe('ffffffff-ffff-7000-8000-000000000000');
    expect(mathRandom).not.toHaveBeenCalled();
  });
});
