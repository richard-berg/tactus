import type { Page } from '@playwright/test';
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
import { MEMBER } from './seed.ts';
import { signIn } from './signin.ts';

test.use({ timezoneId: 'UTC' });
const org = '/o/synthetic-alpha';
const membership = '**/api/v1/orgs/*/me';
const key = 'tactus.asOf.' + ORG_A;
const stored = '2026-10-23 23:00:00.000000+00';
const header = 'tactus-as-of';
const expected = '2026-10-23T23:00:00Z';
const banner =
  /Viewing Synthetic Alpha as of Oct 23, 2026, 7:00 PM America\/New_York \(Oct 23, 2026, 11:00 PM UTC\) · Read-only/;
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
function requests(page: Page) {
  const headers: (string | undefined)[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/orgs/' + ORG_A + '/me'))
      headers.push(request.headers()[header]);
  });
  return headers;
}
async function selectTime(page: Page) {
  await page.locator('input[type=date]').fill('2026-10-23');
  await page.locator('input[type=time]').fill('19:00');
}
async function enter(page: Page) {
  await button(page, 'As of…').click();
  await selectTime(page);
  await button(page, 'View').click();
  await expect(page.getByRole('region')).toContainText(banner);
}

test('keyboard picker, confirmed as-of membership, change and live refetch', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(org));
  const open = button(page, 'As of…');
  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    expect(
      await dialog.evaluate((element) =>
        element.contains(document.activeElement),
      ),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.click();
  await page.getByLabel('Date').fill('2099-01-01');
  await button(page, 'View').click();
  await expect(dialog).toContainText('future');
  await selectTime(page);
  await expect(dialog).toContainText('11:00 PM UTC');
  await expectAccessible(page, 'time-travel-picker');
  const headers = requests(page);
  const block = Promise.withResolvers<boolean>();
  await page.route(
    membership,
    async (route) => {
      await block.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await button(page, 'View').click();
  try {
    await expect(page.getByRole('region')).toContainText('Applying…');
    await expect(button(page, 'Exit')).toBeEnabled();
    await expect(page.locator('main')).toHaveCount(0);
  } finally {
    block.resolve(true);
  }
  await expect(page.getByRole('region')).toContainText(banner);
  expect(headers).toEqual([expected]);
  await expect(page.locator('main')).toContainText('Oct 23, 2026');
  await expectAccessible(page, 'time-travel-banner');
  const change = button(page, 'Change');
  await change.focus();
  await page.keyboard.press('Tab');
  await expect(button(page, 'Exit')).toBeFocused();
  await change.click();
  await expect(page.getByLabel('Time', { exact: true })).toHaveValue('19:00');
  await page.getByLabel('Time', { exact: true }).fill('18:00');
  await button(page, 'View').click();
  await expect(page.getByRole('region')).toContainText('6:00 PM');
  expect(headers.at(-1)).toBe('2026-10-23T22:00:00Z');
  await button(page, 'Exit').click();
  await expect(open).toBeVisible();
  await expect(change).toHaveCount(0);
  expect(headers).toEqual([expected, '2026-10-23T22:00:00Z', undefined]);
  expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
});

test('the tab keeps its own selection across reloads and forgets on sign-out', async ({
  page,
  context,
}) => {
  await signIn(page);
  await page.goto(appUrl(org));
  await enter(page);
  const second = await context.newPage();
  const headers = requests(second);
  await second.goto(appUrl(org));
  await expect(button(second, 'As of…')).toBeVisible();
  await expect(button(second, 'Exit')).toHaveCount(0);
  expect(headers).toEqual([undefined]);
  await page.reload();
  await expect(page.getByRole('region')).toContainText(banner);
  await button(page, 'Synthetic Operator').click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(appUrl('/sign-in'));
  expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
});

test('a changed account resets the instant before another membership is fetched', async ({
  page,
  context,
}) => {
  await signIn(page);
  await page.goto(appUrl(org));
  await enter(page);
  const other = await context.newPage();
  await other.goto(appUrl('/orgs'));
  await button(other, 'Sign out').click();
  await expect(other).toHaveURL(appUrl('/sign-in'));
  await signIn(other, MEMBER);
  const headers = requests(page);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(button(page, 'Synthetic Member')).toBeVisible();
  expect(headers).toEqual([undefined]);
  expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
});

test('a member cannot choose a time and a planted selection gets one notice and a fresh live request', async ({
  page,
  problems,
}) => {
  await signIn(page, MEMBER);
  await expect(page.locator('h1')).toHaveText('Synthetic Alpha');
  await expect(button(page, 'As of…')).toHaveCount(0);
  await page.evaluate(
    ([k, v]) => {
      sessionStorage.setItem(k, v);
    },
    [key, stored] as const,
  );
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 403 /,
  );
  const headers = requests(page);
  const first = page.waitForResponse(membership);
  await page.reload();
  expect((await first).status()).toBe(403);
  await expect(page.getByRole('status')).toContainText(
    'Time travel ended: You don’t have permission to do that.',
  );
  expect(headers).toEqual([expected, undefined]);
  expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
  await button(page, 'Dismiss').click();
  await expect(page.getByRole('region')).toHaveCount(0);
});

test('command control explains read-only and localizes a refused POST', async ({
  page,
  problems,
}) => {
  await signIn(page);
  await page.goto(new URL(org + '/test-admin', pseudoUrl()).href);
  const command = button(page, 'Administration');
  await enter(page);
  await expect(command).toBeDisabled();
  await expect(command).toHaveAccessibleDescription(
    'Exit time travel to make changes.',
  );
  await button(page, 'Exit').click();
  await expect(command).toBeEnabled();
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 409 /,
  );
  await page.route('**/api/v1/orgs/*/mail-allowlist', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/problem+json',
      json: {
        type: 'https://jointactus.com/problems/time-travel-read-only',
        status: 409,
        title: 'Read only',
        instance: 'urn:uuid:01920000-0000-7000-8000-000000000135',
      },
    }),
  );
  await command.click();
  await expect(page.locator('main')).toContainText(
    'You can’t make changes while viewing the past.',
  );
});

test('picker and confirmed view localize and fit narrow screens', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(pseudoUrl(org + '/test-admin'));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.locator('button[aria-haspopup=dialog]').click();
  await selectTime(page);
  await expectNoUnlocalizedText(page);
  await expectNoHorizontalScroll(page);
  await page.locator('dialog button[type=submit]').click();
  await expect(page.locator('main button')).toBeDisabled();
  await expectNoUnlocalizedText(page);
  await expectNoHorizontalScroll(page);
});

test('a wrong echo is an error and cannot populate the new view', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(org));
  await button(page, 'As of…').click();
  await selectTime(page);
  await page.route(
    membership,
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          [header]: '2026-10-23 22:00:00.000000+00',
        },
      });
    },
    { times: 1 },
  );
  await button(page, 'View').click();
  await expect(page.getByRole('alert')).toContainText('did not confirm');
  await expect(page.locator('h1')).toHaveCount(0);
  await button(page, 'Exit').click();
  await expect(button(page, 'As of…')).toBeVisible();
});

test('a 401 forgets the tab selection before redirecting to sign-in', async ({
  page,
  context,
  problems,
}) => {
  await signIn(page);
  await page.goto(appUrl(org));
  await enter(page);
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 401 /,
  );
  await context.clearCookies();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
});

test('a failed historical membership offers Exit on entry and on reload', async ({
  page,
  problems,
}) => {
  await signIn(page);
  await page.goto(appUrl(org));
  const open = button(page, 'As of…');
  await expect(open).toBeVisible();
  const headers = requests(page);
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 500 /,
    // The router logs the guard's handled error on a direct visit.
    /^[\w$]+: Could not load membership\n\s+at queryFn /,
  );
  await page.route(membership, (route) => {
    if (!route.request().headers()[header]) return route.continue();
    return route.fulfill({
      status: 500,
      contentType: 'application/problem+json',
      json: {
        type: 'https://jointactus.com/problems/internal-error',
        title: 'Internal error',
        status: 500,
        instance: 'urn:uuid:01920000-0000-7000-8000-000000000135',
      },
    });
  });
  const error = page.getByRole('alert');
  for (const reload of [false, true]) {
    await open.click();
    await selectTime(page);
    await button(page, 'View').click();
    await expect(error).toContainText('We couldn’t load the selected time.');
    if (reload) {
      await page.reload();
      await expect(error).toContainText('We couldn’t load the selected time.');
    }
    await expect(page.locator('h1')).toHaveCount(0);
    expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBe(
      stored,
    );
    const live = page.waitForResponse(membership);
    await button(page, 'Exit').click();
    expect((await live).status()).toBe(200);
    await expect(open).toBeVisible();
    await expect(page.locator('h1')).toHaveText('Synthetic Alpha');
    expect(
      await page.evaluate((k) => sessionStorage.getItem(k), key),
    ).toBeNull();
  }
  expect(headers).toEqual([expected, undefined, expected, expected, undefined]);
});

test('an open picker checks the wall clock again when submitting a formerly future time', async ({
  page,
}) => {
  await signIn(page);
  await page.clock.setFixedTime('2026-10-23T22:59:00Z');
  await page.goto(appUrl(org));
  await button(page, 'As of…').click();
  await selectTime(page);
  await button(page, 'View').click();
  await expect(page.getByRole('dialog')).toContainText('future');
  await page.clock.setFixedTime('2026-10-23T23:01:00Z');
  await button(page, 'View').click();
  await expect(page.getByRole('region')).toContainText(banner);
});

test('Exit cancels a pending historical membership on reload and fetches live data', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(org));
  await enter(page);
  const headers = requests(page);
  const release = Promise.withResolvers<boolean>();
  await page.route(membership, async (route) => {
    if (route.request().headers()[header]) await release.promise;
    await route.continue();
  });
  const requested = page.waitForRequest(membership);
  await page.reload();
  try {
    expect((await requested).headers()[header]).toBe(expected);
    await expect(page.getByRole('region', { name: 'Notices' })).toContainText(
      'Applying…',
    );
    await expect(page.locator('main')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('Synthetic');
    const live = page.waitForResponse(membership);
    await button(page, 'Exit').click();
    expect((await live).status()).toBe(200);
    await expect(button(page, 'As of…')).toBeVisible();
    await expect(page.locator('h1')).toHaveText('Synthetic Alpha');
  } finally {
    release.resolve(true);
  }
  await expect(page).toHaveURL(appUrl(org));
  await expect(button(page, 'Exit')).toHaveCount(0);
  expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
  expect(headers).toEqual([expected, undefined]);
});
