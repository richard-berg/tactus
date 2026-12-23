import { describe, expect, test } from 'vitest';
import { color, font, minTarget } from './index.ts';

/** WCAG 2.2 relative luminance of a `#rrggbb` color. */
function luminance(hex: string): number {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/);
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const ROLES = [
  'bg',
  'surface',
  'text',
  'textMuted',
  'border',
  'accent',
  'onAccent',
  'danger',
  'warning',
  'success',
  'focusRing',
];

test('the contrast formula gives 21:1 for black on white', () => {
  expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
});

describe.each(['light', 'dark'] as const)('%s scheme', (scheme) => {
  const c = color[scheme];

  test('has every semantic role', () => {
    expect(Object.keys(c).sort()).toEqual([...ROLES].sort());
  });

  const text = ['text', 'textMuted', 'danger', 'warning', 'success'] as const;
  test.each(
    text.flatMap((fg) => (['bg', 'surface'] as const).map((bg) => [fg, bg])),
  )('%s on %s is at least 4.5:1', (fg, bg) => {
    expect(contrast(c[fg], c[bg])).toBeGreaterThanOrEqual(4.5);
  });

  test('onAccent on accent is at least 4.5:1', () => {
    expect(contrast(c.onAccent, c.accent)).toBeGreaterThanOrEqual(4.5);
  });

  test.each(['focusRing', 'border'] as const)(
    '%s on bg is at least 3:1',
    (role) => {
      expect(contrast(c[role], c.bg)).toBeGreaterThanOrEqual(3);
    },
  );
});

test('minTarget is 44px and the base type is 18px at a 16px root', () => {
  expect(minTarget).toBe('2.75rem');
  expect(Number.parseFloat(minTarget) * 16).toBe(44);
  expect(font.size.base).toBe('1.125rem');
  expect(font.family).toContain('system-ui');
});
