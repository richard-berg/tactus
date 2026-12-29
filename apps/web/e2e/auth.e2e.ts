import type { Page } from '@playwright/test';
import {
  appUrl,
  expect,
  expectAccessible,
  expectNoHorizontalScroll,
  expectNoUnlocalizedText,
  pseudoUrl,
  test,
  type Problems,
} from './fixtures.ts';
import { latestCode, messagesTo } from './mail.ts';
import { OPERATOR, requestCode, signIn, verify } from './signin.ts';

const INVALID = "That code didn't work. Check it, or send a new code.";
const UNKNOWN = 'stranger@example.test';

function expectStatus(problems: Problems, status: number) {
  // Chromium reports the HTTP response itself to the console.
  problems.expected.push(
    new RegExp(
      '^Failed to load resource: the server responded with a status of ' +
        String(status) +
        ' ',
    ),
  );
}

async function checkLayout(page: Page) {
  for (const control of await page.locator('input, button').all()) {
    const box = await control.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await expectNoHorizontalScroll(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expectNoHorizontalScroll(page);
}

test('keyboard sign-in, reload and sign-out', async ({ page, problems }) => {
  expectStatus(problems, 401);
  await page.goto(appUrl());
  await expect(page).toHaveURL(appUrl('/sign-in?next=%2F'));
  const after = await messagesTo(OPERATOR);
  await expect(page.getByLabel('Email address')).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Email address')).toBeFocused();
  await page.keyboard.type(OPERATOR);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Send code' })).toBeFocused();
  await page.keyboard.press('Enter');
  const input = page.getByLabel('6-digit code');
  await expect(input).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await page.keyboard.type(await latestCode(OPERATOR, { after }));
  for (const name of ['Sign in', 'Send a new code', 'Use a different email']) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name })).toBeFocused();
  }
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(appUrl('/orgs'));
  await page.reload();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(appUrl('/sign-in'));
  await page.goto(appUrl());
  await expect(page).toHaveURL(appUrl('/sign-in?next=%2F'));
});

test('return path retains the original search', async ({ page, problems }) => {
  expectStatus(problems, 401);
  const url = appUrl('/some/path?x=1');
  await page.goto(url);
  await verify(page, await requestCode(page));
  await expect(page).toHaveURL(url);
});

test('address never enters the URL or history and does not survive reload', async ({
  page,
}) => {
  await page.goto(appUrl('/sign-in?next=%2Fabc'));
  await requestCode(page);
  expect(page.url()).toBe(appUrl('/sign-in/code?next=%2Fabc'));
  const state = await page.evaluate(() => JSON.stringify(history.state));
  expect(state).not.toContain(OPERATOR);
  await page.reload();
  await expect(page).toHaveURL(appUrl('/sign-in?next=%2Fabc'));
  await expect(page.getByLabel('Email address')).toHaveValue('');
});

test('unknown account sees the same flow without receiving mail', async ({
  page,
  problems,
}) => {
  expectStatus(problems, 400);
  await page.goto(appUrl('/sign-in'));
  await page.getByLabel('Email address').fill(UNKNOWN);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(
    page.getByText('We sent a 6-digit code to ' + UNKNOWN + '.'),
  ).toBeVisible();
  await verify(page, '123456');
  await expect(page.getByText(INVALID)).toBeVisible();
  expect(await messagesTo(UNKNOWN)).toBe(0);
  await page.getByRole('button', { name: 'Use a different email' }).click();
  await expect(page.getByLabel('Email address')).toHaveValue('');
});

test('wrong code is announced and focused; a subsequent pasted code succeeds', async ({
  page,
  problems,
}) => {
  expectStatus(problems, 400);
  await page.goto(appUrl('/sign-in'));
  const code = await requestCode(page);
  await verify(page, code === '000000' ? '111111' : '000000');
  await expect(page.locator('[aria-live="polite"]')).toHaveText(INVALID);
  const input = page.getByLabel('6-digit code');
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expectAccessible(page, 'code-error');
  await input.evaluate(
    (field, value) => {
      const data = new DataTransfer();
      data.setData('text/plain', value);
      field.dispatchEvent(
        new ClipboardEvent('paste', {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      );
    },
    code.slice(0, 3) + ' ' + code.slice(3),
  );
  await expect(input).toHaveValue(code);
  await input.press('Enter');
  await expect(page.getByText('Sign out')).toBeVisible();
});

test('resend rotates the code', async ({ page, problems }) => {
  expectStatus(problems, 400);
  await page.goto(appUrl('/sign-in'));
  const first = await requestCode(page);
  const after = await messagesTo(OPERATOR);
  await page.getByRole('button', { name: 'Send a new code' }).click();
  const second = await latestCode(OPERATOR, { after });
  await verify(page, first);
  await expect(page.getByText(INVALID)).toBeVisible();
  await verify(page, second);
  await expect(page.getByText('Sign out')).toBeVisible();
});

test('a session revoked elsewhere clears protected content on the next probe', async ({
  page,
  browser,
  problems,
}) => {
  expectStatus(problems, 401);
  await signIn(page);
  const other = await browser.newContext({
    storageState: await page.context().storageState(),
  });
  try {
    const response = await other.request.delete(appUrl('/api/v1/session'), {
      headers: { Origin: new URL(appUrl()).origin },
    });
    expect(response.status()).toBe(204);
    // TanStack Query refetches active queries on visibilitychange.
    await page.evaluate(() =>
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true })),
    );
    await expect(page).toHaveURL(appUrl('/sign-in?next=%2Forgs'));
    await expect(page.getByText('Sign out')).toBeHidden();
    await expect(page.getByText('Synthetic Alpha')).toBeHidden();
  } finally {
    await other.close();
  }
});

test('email validation links the error and request ID to the field', async ({
  page,
  problems,
}) => {
  expectStatus(problems, 422);
  await page.goto(appUrl('/sign-in'));
  const input = page.getByLabel('Email address');
  await input.fill('bad@localhost');
  await input.press('Enter');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAccessibleDescription(/Request ID/);
  await expect(input).toBeFocused();
  await expectAccessible(page, 'email-error');
});

for (const step of ['email', 'code']) {
  test(step + ' localizes and reflows', async ({ page }) => {
    await page.goto(pseudoUrl('/sign-in'));
    if (step === 'code') {
      await page.getByRole('textbox').fill(UNKNOWN);
      await page.getByRole('button').first().click();
      await expect(page.getByText(UNKNOWN)).toBeVisible();
    }
    await expect(page.getByRole('textbox')).toBeVisible();
    await expectNoUnlocalizedText(page);
    await checkLayout(page);
  });

  test(
    step + ' empty, busy and network failure states',
    async ({ page, problems }) => {
      await page.goto(appUrl('/sign-in'));
      if (step === 'code') await requestCode(page);
      const input = page.getByRole('textbox');
      await expect(input).toBeVisible();
      await expectAccessible(page, step + '-empty');
      const path =
        '**/api/v1/auth/email-code' + (step === 'code' ? '/verify' : '');
      const gate = Promise.withResolvers<boolean>();
      let count = 0;
      problems.expected.push(/Failed to load resource: net::ERR_FAILED/);
      await page.route(path, async (route) => {
        count++;
        await gate.promise;
        await route.abort();
      });
      try {
        await input.fill(step === 'code' ? '123456' : OPERATOR);
        await input.press('Enter');
        await input.press('Enter');
        const pending = page.getByRole('button', {
          name: step === 'code' ? 'Signing in…' : 'Sending…',
        });
        await expect(pending).toBeDisabled();
        await expectAccessible(page, step + '-busy');
        expect(count).toBe(1);
      } finally {
        gate.resolve(true);
      }
      await expect(input).toHaveAccessibleDescription(/Try again/);
      await expect(input).toBeFocused();
    },
  );
}

test('server failure shows only the localized problem and request ID', async ({
  page,
  problems,
}) => {
  expectStatus(problems, 500);
  await page.route('**/api/v1/auth/email-code', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'https://jointactus.com/problems/internal-error',
        title: 'CANARY',
        status: 500,
        instance: 'urn:uuid:01920000-0000-7000-8000-000000000143',
      }),
    }),
  );
  await page.goto(appUrl('/sign-in'));
  const input = page.getByLabel('Email address');
  await input.fill(OPERATOR);
  await input.press('Enter');
  await expect(input).toHaveAccessibleDescription(
    /Something went wrong on our side.*000000000143/,
  );
  await expect(input).toBeFocused();
  await expect(page.getByText('CANARY')).toHaveCount(0);
});

test('the sixth code request shows the wait on both steps and in the pseudo-locale', async ({
  page,
  problems,
}) => {
  expectStatus(problems, 429);
  await page.goto(appUrl('/sign-in'));
  await requestCode(page);
  const resend = page.getByRole('button', { name: 'Send a new code' });
  for (let attempt = 2; attempt <= 6; attempt++) {
    const response = page.waitForResponse('**/api/v1/auth/email-code');
    await resend.click();
    expect((await response).status()).toBe(attempt === 6 ? 429 : 202);
  }
  const wait = /Too many attempts\. Try again in 12 minutes\./;
  await expect(page.getByLabel('6-digit code')).toHaveAccessibleDescription(
    wait,
  );
  await expectAccessible(page, 'code-rate-limited');
  await page.getByRole('button', { name: 'Use a different email' }).click();
  const email = page.getByLabel('Email address');
  await email.fill(OPERATOR);
  await email.press('Enter');
  await expect(email).toHaveAccessibleDescription(wait);
  await expectAccessible(page, 'email-rate-limited');

  await page.goto(pseudoUrl('/sign-in'));
  const input = page.getByRole('textbox');
  await input.fill(OPERATOR);
  await input.press('Enter');
  await expect(input).toHaveAccessibleDescription(/12/);
  await expectNoUnlocalizedText(page);
});

test('verification rounds the retry delay up and keeps the code step focused', async ({
  page,
  problems,
}) => {
  expectStatus(problems, 429);
  await page.goto(appUrl('/sign-in'));
  await requestCode(page);
  await page.route('**/api/v1/auth/email-code/verify', (route) =>
    route.fulfill({
      status: 429,
      headers: { 'Retry-After': '59' },
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'https://jointactus.com/problems/rate-limited',
        title: 'Too many requests',
        status: 429,
        instance: 'urn:uuid:01920000-0000-7000-8000-000000000142',
      }),
    }),
  );
  await verify(page, '123456');
  const input = page.getByLabel('6-digit code');
  await expect(input).toHaveAccessibleDescription(
    /Too many attempts\. Try again in 1 minute\./,
  );
  await expect(input).toBeFocused();
});
