import type { Page } from '@playwright/test';
import { appUrl, expect } from './fixtures.ts';
import { latestCode, messagesTo } from './mail.ts';

export const OPERATOR = 'operator@example.test';

export async function requestCode(page: Page) {
  const after = await messagesTo(OPERATOR);
  await page.getByLabel('Email address').fill(OPERATOR);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByLabel('6-digit code')).toBeVisible();
  return latestCode(OPERATOR, { after });
}

export async function verify(page: Page, code: string) {
  await page.getByLabel('6-digit code').fill(code);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function signIn(page: Page) {
  await page.goto(appUrl('/sign-in'));
  await verify(page, await requestCode(page));
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}
