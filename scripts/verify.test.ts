import { expect, test } from 'vitest';
import { trim } from './verify.js';

test('keeps short output whole', () => {
  expect(trim('a\nb\nc\n', 2)).toBe('a\nb\nc');
});

test('keeps both ends of long output and says how much it cut', () => {
  const output = Array.from({ length: 10 }, (_, i) => String(i)).join('\n');
  expect(trim(output, 2).split('\n')).toEqual([
    '0',
    '1',
    '… 6 lines cut; rerun the step shown above to see them …',
    '8',
    '9',
  ]);
});
