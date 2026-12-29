import type { Page } from '@playwright/test';
import { appUrl, expect } from './fixtures.ts';
import { latestCode, messagesTo } from './mail.ts';

import { OPERATOR } from './seed.ts';
export { OPERATOR };

export async function requestCode(page: Page, email = OPERATOR) {
  const after = await messagesTo(email);
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByLabel('6-digit code')).toBeVisible();
  return latestCode(email, { after });
}

export async function verify(page: Page, code: string) {
  await page.getByLabel('6-digit code').fill(code);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function signIn(page: Page, email = OPERATOR) {
  await page.goto(appUrl('/sign-in'));
  await verify(page, await requestCode(page, email));
  await expect(page.locator('h1')).toBeFocused();
}
