import type { Page } from '@playwright/test';
import type { components } from '@tactus/api-client';
import { ORG_A } from '@tactus/test-db/fixtures';
import {
  appUrl,
  expect,
  expectAccessible,
  expectNoHorizontalScroll,
  expectNoUnlocalizedText,
  pseudoUrl,
  test,
} from './fixtures.ts';
import { signIn } from './signin.ts';

const path = '/account/passkeys';
const label = 'Passkey name (optional)';
const passkey = 'Sign in with a passkey';
const empty = 'You haven’t added any passkeys yet.';

async function authenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send(
    'WebAuthn.addVirtualAuthenticator',
    {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    },
  );
  return () =>
    cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
}

async function check(page: Page, state: string) {
  await expectNoHorizontalScroll(page);
  for (const control of await page
    .locator('input:visible,button:visible,a:visible:not([href="#main"])')
    .all()) {
    const box = await control.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  await expectAccessible(page, 'passkeys-' + state);
}

test('register, use and retry removing a discoverable passkey by keyboard', async ({
  page,
  problems,
}) => {
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 400 /,
  );
  const removeAuthenticator = await authenticator(page);
  await signIn(page);
  const alpha = page.getByRole('link', { name: /Synthetic Alpha/ });
  await alpha.press('Enter');
  await page.getByRole('button', { name: 'Synthetic Operator' }).press('Enter');
  const menu = page.getByRole('menuitem', { name: 'Passkeys' });
  await expect(menu).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(appUrl(path));
  await expect(page.getByText(empty)).toBeVisible();
  await check(page, 'empty');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel(label)).toBeFocused();
  await page.keyboard.type('Laptop');
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('button', { name: 'Add a passkey' }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Laptop')).toBeVisible();
  await expect(page.locator('time')).toBeVisible();
  await check(page, 'one');
  await page.getByRole('button', { name: 'Sign out' }).press('Enter');
  await expect(page.getByRole('button', { name: passkey })).toBeVisible();
  // A direct visit to sign-in can retain the previous viewer's tab selection.
  const key = 'tactus.asOf.' + ORG_A;
  await page.evaluate((k) => {
    sessionStorage.setItem(k, '2026-10-23 23:00:00.000000+00');
  }, key);
  await page.goto(appUrl('/sign-in'));
  await expect(page.getByRole('button', { name: passkey })).toBeVisible();
  await check(page, 'sign-in');
  await page.getByRole('button', { name: 'Send code' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: passkey })).toBeFocused();
  expect(
    await page.evaluate((k) => sessionStorage.getItem(k), key),
  ).not.toBeNull();
  const membership = page.waitForRequest('**/api/v1/orgs/' + ORG_A + '/me');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
  await alpha.press('Enter');
  expect((await membership).headers()['tactus-as-of']).toBeUndefined();
  await expect(page.getByRole('button', { name: 'As of…' })).toBeVisible();
  await page.goto(appUrl(path));
  await expect(page.getByText('Laptop')).toBeVisible();
  const remove = page.getByRole('button', { name: 'Remove', exact: true });
  await remove.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await check(page, 'remove');
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();

  await page.goto(pseudoUrl(path));
  await expect(page.getByText('Laptop')).toBeVisible();
  await expectNoUnlocalizedText(page);
  await page.locator('li button').press('Enter');
  await expect(dialog).toBeVisible();
  await expectNoUnlocalizedText(page);
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button').last()).toBeFocused();
  const deletion = '**/api/v1/passkeys/*';
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 503 /,
  );
  await page.route(
    deletion,
    (route) => route.fulfill({ status: 503, body: '' }),
    { times: 1 },
  );
  await page.keyboard.press('Enter');
  const notice = page.locator('[aria-live="polite"]');
  await expect(notice).toHaveText(/\S/);
  await expect(notice).toBeVisible();
  await expect(page.locator('li').getByText('Laptop')).toBeVisible();
  await expectNoUnlocalizedText(page);

  await page.locator('li button').press('Enter');
  const removed = page.waitForResponse(deletion);
  await dialog.getByRole('button').last().press('Enter');
  expect((await removed).status()).toBe(204);
  await expect(page.getByText('Laptop')).toHaveCount(0);
  await expect(notice).toBeEmpty();
  await expectNoUnlocalizedText(page);
  await page.goto(appUrl(path));
  await expect(page.getByText(empty)).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).press('Enter');
  await page.getByRole('button', { name: passkey }).press('Enter');
  await expect(page.getByText(/Passkey sign-in failed/)).toBeVisible();
  await removeAuthenticator();
});

test.describe('New York device', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('a person without a display zone sees the local creation date in the list and removal dialog', async ({
    page,
  }) => {
    await signIn(page);
    const key: components['schemas']['PasskeySummary'] = {
      id: '01920000-0000-7000-8000-000000000141',
      name: 'Laptop',
      createdAt: '2026-03-08T03:30:00Z',
      deviceType: 'singleDevice',
      backedUp: false,
    };
    await page.route('**/api/v1/passkeys', (route) =>
      route.fulfill({ json: { items: [key] } }),
    );
    await page.goto(appUrl(path));
    const date = page.locator('li time');
    await expect(date).toHaveText('Mar 7, 2026');
    await expect(date).toHaveAttribute('datetime', key.createdAt);
    await page
      .getByRole('button', { name: 'Remove', exact: true })
      .press('Enter');
    await expect(page.getByRole('dialog').locator('time')).toHaveText(
      'Mar 7, 2026',
    );
  });
});

test('cancelled passkey prompt returns quietly', async ({ page }) => {
  const remove = await authenticator(page);
  await page.goto(appUrl('/sign-in'));
  await remove();
  // Headless Chrome has no OS dialog to dismiss. Expire the pending
  // request in the browser to produce the same NotAllowedError.
  await page.route('**/api/v1/auth/passkey/options', async (route) => {
    const response = await route.fetch();
    const body: unknown = await response.json();
    if (typeof body !== 'object' || !body) throw new Error('Missing options');
    await route.fulfill({ response, json: { ...body, timeout: 100 } });
  });
  const options = page.waitForResponse('**/api/v1/auth/passkey/options');
  await page.getByRole('button', { name: passkey }).press('Enter');
  await options;
  await expect(page.getByRole('button', { name: passkey })).toBeEnabled({
    timeout: 15000,
  });
  await expect(page.locator('#auth-error')).toBeEmpty();
});
