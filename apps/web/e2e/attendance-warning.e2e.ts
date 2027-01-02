import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { SPA_HEADERS } from '../security-headers.ts';
import { expectAccessible, expectNoHorizontalScroll } from './fixtures.ts';

declare global {
  interface Window {
    testWarning: {
      attempts: unknown[];
      changeDecision(): void;
      changeProposal(): void;
      finish(result: 'completed' | 'unavailable'): void;
      loseResponse(): void;
    };
  }
}

// This component is intentionally absent from the SPA. Bundle its fixture in
// memory with the same CSS and headers and reject every unrelated request.
test('an attendance warning takes one extra click, allows cancellation and retries only the same decision', async ({
  page,
}) => {
  const result = await build({
    envDir: false,
    logLevel: 'error',
    build: {
      write: false,
      sourcemap: false,
      rolldownOptions: {
        input: 'e2e/fixtures/attendance-warning.tsx',
        output: {
          entryFileNames: 'warning.js',
          assetFileNames: '[name][extname]',
        },
      },
    },
  });
  const files = new Map<string, string>();
  for (const bundle of [result].flat()) {
    if (!('output' in bundle)) continue;
    for (const file of bundle.output) {
      if (file.type === 'chunk') files.set('/' + file.fileName, file.code);
      else if (file.fileName.endsWith('.css'))
        files.set('/warning.css', String(file.source));
    }
  }
  files.set(
    '/',
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Attendance review</title><link rel="stylesheet" href="/warning.css"><script type="module" src="/warning.js"></script></head><body></body></html>',
  );
  const origin = 'https://warning.example.test';
  const problems: string[] = [];
  page.on('pageerror', () => problems.push('Page error'));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push('Console error');
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const body = files.get(url.pathname);
    if (url.origin !== origin || !body || route.request().method() !== 'GET') {
      problems.push('Unexpected request');
      await route.abort();
      return;
    }
    await route.fulfill({
      status: 200,
      headers: SPA_HEADERS,
      body,
      contentType:
        url.pathname === '/'
          ? 'text/html'
          : url.pathname.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
    });
  });

  await page.goto(origin);
  const open = page.getByRole('button', { name: 'Review change' });
  const dialog = page.getByRole('dialog', {
    name: 'Attendance policy warning',
  });
  const cancel = page.getByRole('button', { name: 'Cancel' });
  const proceed = page.getByRole('button', { name: 'Continue' });
  const attempts = () => page.evaluate(() => window.testWarning.attempts);

  await open.press('Enter');
  await expect(cancel).toBeFocused();
  await expect(dialog).toHaveAccessibleDescription(/4 absence points/);
  await expect(dialog.getByRole('button')).toHaveCount(2);
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await expectAccessible(page, 'attendance-warning');
  await page.keyboard.press('Shift+Tab');
  await expect(proceed).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.click();
  await cancel.click();
  await expect(open).toBeFocused();
  expect(await attempts()).toEqual([]);

  await open.click();
  await proceed.press('Enter');
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Checking this change…' }),
  ).toBeDisabled();
  expect(await attempts()).toHaveLength(1);
  await page.evaluate(() => {
    window.testWarning.loseResponse();
  });
  await expect(page.getByRole('alert')).toContainText('couldn’t confirm');
  await expect(page.locator('body')).not.toContainText(
    'synthetic-private-detail',
  );
  await expectAccessible(page, 'attendance-warning-retry');
  await page.getByRole('button', { name: 'Try again' }).click();
  const sent = await attempts();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  await page.evaluate(() => {
    window.testWarning.finish('completed');
  });
  await expect(open).toBeFocused();

  await open.click();
  await proceed.click();
  await page.evaluate(() => {
    window.testWarning.changeDecision();
  });
  await expect(dialog).toHaveAccessibleDescription(/5 absence points/);
  await page.evaluate(() => {
    window.testWarning.finish('completed');
  });
  await expect(cancel).toBeFocused();
  await page.evaluate(() => {
    window.testWarning.changeProposal();
  });
  await expect(dialog).toHaveAccessibleDescription(/Updated proposal/);
  await proceed.click();
  await page.evaluate(() => {
    window.testWarning.finish('unavailable');
  });
  await expect(page.getByRole('alert')).toContainText('no longer available');
  await expect(proceed).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  expect(await attempts()).toHaveLength(4);
  expect(problems).toEqual([]);
});
