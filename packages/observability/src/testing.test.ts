import { describe, expect, test } from 'vitest';
import { canary, captureLogs, expectNoCanaries } from './testing.ts';

describe('canary()', () => {
  test('is unique, [a-z0-9-] only, and at most 40 characters', () => {
    const values = new Set<string>();
    for (const label of [
      'private_note',
      'synthetic_child.private_note',
      'A very long label: with Punctuation, Spaces & UPPER case!',
      '',
      '___',
    ]) {
      for (let i = 0; i < 50; i++) values.add(canary(label));
    }
    expect(values.size).toBe(250);
    for (const value of values) {
      expect(value).toMatch(
        /^tactus-canary-[a-z0-9]+(-[a-z0-9]+)*-[0-9a-f]{8}$/,
      );
      expect(value.length).toBeLessThanOrEqual(40);
    }
    expect(canary('private_note')).toMatch(
      /^tactus-canary-private-note-[0-9a-f]{8}$/,
    );
  });
});

describe('expectNoCanaries()', () => {
  const leaked = canary('leaked');
  const other = canary('other');

  test('passes when no canary appears', () => {
    expect(() => {
      expectNoCanaries({ text: 'clean', err: new Error('clean') }, [
        leaked,
        other,
      ]);
    }).not.toThrow();
  });

  test.each([
    ['a string', () => `prefix ${leaked} suffix`],
    ['a nested object', () => ({ a: [{ b: { c: `x${leaked}x` } }] })],
    ['an object key', () => ({ [leaked]: 1 })],
    ['an Error message', () => new Error(`m ${leaked}`)],
    [
      'an Error stack only',
      () => {
        const error = new Error('m');
        error.stack = `Error: m\n    at ${leaked} (file.ts:1:1)`;
        return error;
      },
    ],
    [
      'an Error cause',
      () => new Error('outer', { cause: new Error(`inner ${leaked}`) }),
    ],
    [
      'AggregateError.errors',
      () => new AggregateError([new Error(leaked)], 'many'),
    ],
    ['a Buffer', () => ({ body: Buffer.from(`bytes ${leaked} bytes`) })],
    ['a typed array', () => new TextEncoder().encode(leaked)],
    ['a Map', () => new Map([['k', leaked]])],
    ['a Set', () => new Set([leaked])],
  ])('fails on a leak in %s, naming the canary', (_, output) => {
    expect(() => {
      expectNoCanaries(output(), [other, leaked]);
    }).toThrow(leaked);
  });

  test('names every leaked canary with the text around it', () => {
    let message = '';
    try {
      expectNoCanaries(
        { log: `before ${leaked} after`, nested: { value: other } },
        [leaked, other],
      );
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(
      `${leaked} leaked at $.log: "…before ${leaked} after…"`,
    );
    expect(message).toContain(`${other} leaked at $.nested.value`);
  });

  test('survives circular and hostile output', () => {
    const circular: Record<string, unknown> = { value: leaked };
    circular['self'] = circular;
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(() => {
      expectNoCanaries({ circular, proxy }, [leaked]);
    }).toThrow(leaked);
  });
});

test('captureLogs() keeps the text and parses each line', () => {
  const capture = captureLogs();
  capture.destination.write('{"a":1}\n');
  capture.destination.write('{"b":2}\n');
  expect(capture.text()).toBe('{"a":1}\n{"b":2}\n');
  expect(capture.records()).toEqual([{ a: 1 }, { b: 2 }]);
});
