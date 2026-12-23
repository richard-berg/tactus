import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { renderTokensCss, TOKENS_CSS } from './css.ts';
import { color } from './index.ts';

test('tokens.css equals generate:css output (drift)', async () => {
  expect(await readFile(TOKENS_CSS, 'utf8')).toBe(renderTokensCss());
});

test('light is the default and dark follows the OS setting', () => {
  const [light = '', dark = ''] = renderTokensCss().split(
    '@media (prefers-color-scheme: dark)',
  );
  expect(light).toContain(`--tactus-color-bg: ${color.light.bg};`);
  expect(light).toContain(`--tactus-color-on-accent: ${color.light.onAccent};`);
  expect(dark).toContain(`--tactus-color-bg: ${color.dark.bg};`);
  expect(dark).toContain(`--tactus-color-focus-ring: ${color.dark.focusRing};`);
});
