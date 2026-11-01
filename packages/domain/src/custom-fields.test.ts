import { describe, expect, test } from 'vitest';
import type { z } from 'zod';
import {
  CUSTOM_FIELD_KEY_PATTERN,
  CUSTOM_FIELD_OPTION_TYPES,
  CUSTOM_FIELD_TYPES,
  CustomFieldKey,
  CustomFieldLabel,
  CustomFieldOption,
  CustomValuesPatch,
} from './custom-fields.ts';

const ok = (schema: z.ZodType, value: unknown) => {
  expect(schema.safeParse(value).success, JSON.stringify(value)).toBe(true);
};
const bad = (schema: z.ZodType, value: unknown) => {
  expect(schema.safeParse(value).success, JSON.stringify(value)).toBe(false);
};

describe('CustomFieldKey', () => {
  test.each(['a', 'voice_range', 'x1', `a${'b'.repeat(39)}`])(
    'accepts %s',
    (key) => {
      ok(CustomFieldKey, key);
      expect(CUSTOM_FIELD_KEY_PATTERN.test(key)).toBe(true);
    },
  );
  test.each([
    '',
    '1a',
    '_a',
    'Voice',
    'voice-range',
    'voice range',
    `a${'b'.repeat(40)}`,
    3,
  ])('rejects %j', (key) => {
    bad(CustomFieldKey, key);
  });
});

describe('CustomFieldLabel', () => {
  test('trims, and allows 1 to 80 characters', () => {
    expect(CustomFieldLabel.parse('  Voice range ')).toBe('Voice range');
    ok(CustomFieldLabel, 'x'.repeat(80));
    bad(CustomFieldLabel, 'x'.repeat(81));
    bad(CustomFieldLabel, '   ');
  });
});

describe('CustomFieldOption', () => {
  test('a value key, a label, and an optional retired flag', () => {
    ok(CustomFieldOption, { value: 'high', label: 'High' });
    ok(CustomFieldOption, { value: 'high', label: 'High', retired: true });
    bad(CustomFieldOption, { value: 'High', label: 'High' });
    bad(CustomFieldOption, { value: 'high' });
  });
});

describe('CustomValuesPatch', () => {
  test('keys must be field keys; values are checked by the command', () => {
    ok(CustomValuesPatch, {});
    ok(CustomValuesPatch, { voice_range: 'high', buddy: null, n: [1, 'x'] });
    bad(CustomValuesPatch, { 'Not A Key': 'x' });
    bad(CustomValuesPatch, ['x']);
  });

  test('error messages never quote a value', () => {
    const secret = 'tactus-canary-custom-1f3a9c2b';
    for (const input of [{ [secret]: secret }, secret, [secret]]) {
      const result = CustomValuesPatch.safeParse(input);
      expect(result.success).toBe(false);
      for (const issue of result.error?.issues ?? []) {
        expect(issue.message).not.toContain(secret);
      }
    }
  });
});

test('the option types are select and multi_select', () => {
  expect(CUSTOM_FIELD_OPTION_TYPES).toEqual(['select', 'multi_select']);
  for (const type of CUSTOM_FIELD_OPTION_TYPES) {
    expect(CUSTOM_FIELD_TYPES).toContain(type);
  }
});
