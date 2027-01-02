import { expect, test } from '@playwright/test';
import { DEMO_HEADERS, demoFiles } from '../demo.ts';
import { expectAccessible, expectNoHorizontalScroll } from './fixtures.ts';

test('walk through a fictional rehearsal by keyboard on a static origin', async ({
  page,
}) => {
  const files = await demoFiles();
  const origin = 'https://demo.example.test';
  const problems: string[] = [];
  page.on('pageerror', () => problems.push('Page error'));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().includes('404'))
      problems.push('Console error');
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const key = url.pathname.slice(1) || 'index.html';
    if (
      url.origin !== origin ||
      request.method() !== 'GET' ||
      url.search ||
      (!files.has(key) && key !== 'missing') ||
      key === '_headers'
    ) {
      problems.push('Unexpected request');
      await route.abort();
      return;
    }
    await route.fulfill({
      status: files.has(key) ? 200 : 404,
      headers: DEMO_HEADERS,
      contentType: key === 'tour.css' ? 'text/css' : 'text/html',
      body: files.get(key) ?? files.get('404.html') ?? '',
    });
  });

  await page.goto(origin);
  const roles = [
    ['Member', 'Update RSVP', 'Your RSVP'],
    ['Section leader', 'Send reminder', '29 replies'],
    ['Admin', 'Invite members', 'Voice parts'],
  ] as const;
  for (const [name, action, detail] of roles) {
    if (name !== 'Member') {
      const link = page.getByRole('link', { name });
      await link.focus();
      await page.keyboard.press('Enter');
    }
    await expect(page.locator('nav [aria-current=page]')).toHaveText(name);
    await expect(
      page.getByText('Fictional choir · Read-only demo'),
    ).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Copper Rail Chamber Singers',
    );
    await expect(page.getByText(detail, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: action })).toBeDisabled();
    await expectNoHorizontalScroll(page);
    await expectAccessible(
      page,
      'demo-' + name.toLowerCase().replace(' ', '-'),
    );
  }

  await page.locator('summary').press('Enter');
  await expect(page.getByText(/check your spam folder/)).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectAccessible(page, 'demo-help');
  const missing = await page.goto(origin + '/missing');
  expect(missing?.status()).toBe(404);
  await expectAccessible(page, 'demo-missing');
  await page
    .getByRole('link', { name: 'Return to the member view' })
    .press('Enter');
  await expect(page.locator('nav [aria-current=page]')).toHaveText('Member');
  expect(await page.context().cookies()).toEqual([]);
  expect(problems).toEqual([]);
});
