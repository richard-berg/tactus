// Target: packages/domain/src/events/payload-messages.test.ts
// #104: the payload rule's errors carry fixed literal messages, with the field path as a property.
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { assertPayloadShape, defineEvent } from './index.ts';

const UNKNOWN_KEYS = 'an event payload field allows unknown keys';
const NOT_ALLOWED =
  'an event payload field may hold only IDs, enums, instants, numbers, flags, or directoryText()';

/** The error `fn` throws; fails if it doesn't throw. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('assertPayloadShape()', () => {
  test.each([
    ['a plain string', { note: z.string() }, 'note', NOT_ALLOWED],
    [
      'a plain string inside an array of objects',
      { items: z.array(z.object({ id: z.uuid(), note: z.string() })) },
      'items[].note',
      NOT_ALLOWED,
    ],
    ['a record', { map: z.record(z.string(), z.uuid()) }, 'map', NOT_ALLOWED],
    [
      'a loose object',
      { o: z.looseObject({ id: z.uuid() }) },
      'o',
      UNKNOWN_KEYS,
    ],
    [
      'a nested loose object',
      { o: z.object({ inner: z.looseObject({}) }) },
      'o.inner',
      UNKNOWN_KEYS,
    ],
  ])(
    '%s: a TypeError with a literal message and { path }',
    (_, shape, path, message) => {
      const error = thrown(() => {
        assertPayloadShape(shape);
      });
      expect(error).toBeInstanceOf(TypeError);
      expect(error).toMatchObject({ message, path });
    },
  );

  test('the path is never in the message', () => {
    const error = thrown(() => {
      assertPayloadShape({ distinctiveFieldName: z.string() });
    });
    expect(String(error)).not.toContain('distinctiveFieldName');
    expect(error).toMatchObject({ path: 'distinctiveFieldName' });
  });
});

test('defineEvent() passes the payload rule error through', () => {
  const error = thrown(() =>
    defineEvent('synthetic.added', { note: z.string() }),
  );
  expect(error).toBeInstanceOf(TypeError);
  expect(error).toMatchObject({ message: NOT_ALLOWED, path: 'note' });
});
