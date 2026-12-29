import type { components } from '@tactus/api-client';
import type { Page } from '@playwright/test';
import {
  appUrl,
  expect,
  expectAccessible,
  expectNoUnlocalizedText,
  expectNoHorizontalScroll,
  pseudoUrl,
  setLoginRole,
  test,
} from './fixtures.ts';
import { signIn } from './signin.ts';
import { MEMBER, NOBODY, OPERATOR } from './seed.ts';

const alpha = '/o/synthetic-alpha';
const beta = '/o/synthetic-beta';
const missing = "We couldn't find that organization";
const denied = "You don't have access to this page";

async function checkPage(page: Page, heading: string, title = heading) {
  await expect(page.locator('h1')).toHaveText(heading);
  await expect(page.locator('h1')).toBeFocused();
  await expect(page).toHaveTitle(title + ' · Tactus');
}
async function overview(page: Page, name: string) {
  await checkPage(page, name, 'Overview · ' + name);
  await expect(
    page.getByRole('button', { name: name + ' Evaluation' }),
  ).toBeVisible();
}
test('choose, remember, switch, and forget on sign-out', async ({ page }) => {
  await signIn(page);
  await expect(page).toHaveURL(appUrl('/orgs'));
  await checkPage(page, 'Choose an organization');
  await expect(page.getByRole('link', { name: 'Passkeys' })).toBeVisible();
  await expectAccessible(page, 'orgs');
  await page.evaluate(() => {
    localStorage.setItem('tactus:lastOrgSlug', 'no-longer-listed');
  });
  await page.goto(appUrl());
  await expect(page).toHaveURL(appUrl('/orgs'));
  await checkPage(page, 'Choose an organization');
  await page.getByRole('link', { name: /Synthetic Alpha/ }).click();
  await expect(page).toHaveURL(appUrl(alpha));
  await overview(page, 'Synthetic Alpha');
  await expectAccessible(page, 'overview');
  await page.goto(appUrl());
  await expect(page).toHaveURL(appUrl(alpha));
  await overview(page, 'Synthetic Alpha');
  await page.getByRole('button', { name: /Synthetic Alpha/ }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await expectAccessible(page, 'switcher');
  await page.getByRole('menuitem', { name: /Synthetic Beta/ }).click();
  await expect(page).toHaveURL(appUrl(beta));
  await overview(page, 'Synthetic Beta');
  await expect(page.locator('body')).not.toContainText('Alpha');
  await page.goto(appUrl());
  await expect(page).toHaveURL(appUrl(beta));
  await overview(page, 'Synthetic Beta');
  await page.getByRole('button', { name: 'Synthetic Operator' }).click();
  await expect(page.getByText('operator@example.test')).toBeVisible();
  await expectAccessible(page, 'account');
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(appUrl('/sign-in'));
  expect(
    await page.evaluate(() => localStorage.getItem('tactus:lastOrgSlug')),
  ).toBeNull();
});

test('one organization, foreign and unknown slugs, capability guard', async ({
  page,
}) => {
  await signIn(page, MEMBER);
  await expect(page).toHaveURL(appUrl(alpha));
  await overview(page, 'Synthetic Alpha');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-GB');
  await expect(page.locator('main')).toContainText(
    /Today, \d{1,2} \w{3,4} \d{4}/,
  );
  let lookups = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/v1/me/orgs')) lookups++;
  });
  for (const slug of [beta, '/o/no-such-org', '/o/Bad_Slug!']) {
    await page.goto(appUrl(slug));
    await checkPage(page, missing);
  }
  // The invalid slug never gets as far as listMyOrgs.
  expect(lookups).toBe(2);
  await expectAccessible(page, 'org-missing');
  await page.goto(new URL(alpha + '/test-admin', pseudoUrl()).href);
  await checkPage(page, denied, denied + ' · Synthetic Alpha');
  await expectAccessible(page, 'access');
  await page.getByRole('link', { name: 'Go to overview' }).click();
  await overview(page, 'Synthetic Alpha');
});

test('people with no organizations can reach passkeys by keyboard', async ({
  page,
}) => {
  await signIn(page, NOBODY);
  await checkPage(page, 'No organizations');
  await expectAccessible(page, 'no-orgs');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Passkeys' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(appUrl('/account/passkeys'));
  await checkPage(page, 'Passkeys');
  await expect(
    page.getByRole('button', { name: 'Add a passkey' }),
  ).toBeEnabled();
  await page.getByRole('link', { name: 'Back to Tactus' }).press('Enter');
  await checkPage(page, 'No organizations');
});

test('only the e2e bundle serves the guarded screen to an admin', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(alpha + '/test-admin'));
  await expect(page.locator('h1')).toHaveText('Page not found');
  await page.goto(new URL(alpha + '/test-admin', pseudoUrl()).href);
  await checkPage(page, 'Administration', 'Administration · Synthetic Alpha');
  await page.getByRole('button', { name: /Synthetic Alpha/ }).click();
  await page.getByRole('menuitem', { name: /Synthetic Beta/ }).click();
  await overview(page, 'Synthetic Beta');
  await expect(page).toHaveURL(new URL(beta, pseudoUrl()).href);
  await expect(page.locator('body')).not.toContainText('Alpha');
});

test('changing login access hides member data at the next focus change', async ({
  page,
  problems,
}) => {
  await signIn(page, MEMBER);
  await overview(page, 'Synthetic Alpha');
  // Chromium logs the intentionally provoked 404.
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 404 /,
  );
  try {
    await setLoginRole('alpha', 'org_admin');
    const refetch = page.waitForResponse('**/api/v1/orgs/*/me');
    await refocusWindow(page);
    expect((await refetch).status()).toBe(404);
    await checkPage(page, missing);
    await expect(page.locator('body')).not.toContainText('Alpha');
  } finally {
    await setLoginRole('alpha', null);
  }
});

test('keyboard menus, skip link and responsive navigation', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(alpha));
  await overview(page, 'Synthetic Alpha');
  const skip = page.getByRole('link', { name: 'Skip to main content' });
  await skip.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  await skip.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Tactus' })).toBeFocused();
  for (const [name, organizations] of [
    [
      /Synthetic Alpha/,
      [/Synthetic Alpha/, /Synthetic Beta/, /Synthetic Chorale/],
    ],
    [/Synthetic Operator/, null],
  ] as const) {
    await page.keyboard.press('Tab');
    const trigger = page.getByRole('button', { name });
    await expect(trigger).toBeFocused();
    for (const key of ['Enter', 'Space']) {
      await page.keyboard.press(key);
      const options = page.getByRole('menuitem');
      await expect(options.first()).toBeFocused();
      if (organizations) {
        await expect(options).toHaveCount(organizations.length);
        for (const [index, label] of organizations.entries()) {
          await expect(options.nth(index)).toHaveAccessibleName(label);
        }
      } else {
        await expect(
          page.getByRole('menuitem', { name: 'Sign out', exact: true }),
        ).toHaveCount(1);
      }
      const count = await options.count();
      for (let index = 1; index < count; index++) {
        await page.keyboard.press('ArrowDown');
        await expect(options.nth(index)).toBeFocused();
      }
      if (count === 1) await page.keyboard.press('ArrowDown');
      await expect(options.last()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
    }
  }
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'As of…' })).toBeFocused();
  const menu = page.getByRole('button', { name: 'Menu' });
  const link = page.getByRole('link', { name: 'Overview' });
  const people = page.getByRole('link', { name: 'People' });
  const schedule = page.getByRole('link', { name: 'Schedule' });
  const mobile = (page.viewportSize()?.width ?? 0) < 1024;
  if (mobile) {
    await expect(link).toBeHidden();
    await expect(people).toBeHidden();
    await expect(schedule).toBeHidden();
    await page.keyboard.press('Tab');
    await expect(menu).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expectAccessible(page, 'navigation');
  } else {
    await expect(menu).toBeHidden();
  }
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await expect(link).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Tab');
  await expect(people).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(schedule).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(people).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(link).toBeFocused();
  if (mobile) {
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await menu.click();
    await link.click();
    await expect(menu).toBeFocused();
    await expect(link).toBeHidden();
    await expect(people).toBeHidden();
    await expect(schedule).toBeHidden();
  }
});

async function checkLayout(page: Page) {
  await expectNoHorizontalScroll(page);
  for (const control of await page
    .locator(
      'a:visible:not([href="#main"]),button:visible,[role=menuitem]:visible',
    )
    .all()) {
    const box = await control.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await expectNoHorizontalScroll(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expectNoHorizontalScroll(page);
}

for (const [name, email, path] of [
  ['picker', undefined, '/orgs'],
  ['no organizations', NOBODY, '/'],
  ['missing organization', MEMBER, beta],
  ['access page', MEMBER, alpha + '/test-admin'],
  ['overview', MEMBER, alpha],
] as const) {
  test(name + ' localizes and reflows', async ({ page }) => {
    await signIn(page, email);
    await page.goto(pseudoUrl(path));
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
    await expect(page.locator('h1')).toBeFocused();
    if (name === 'overview') {
      await expect(
        page.locator('nav a[href="/o/synthetic-alpha"]'),
      ).toHaveAttribute('aria-current', 'page');
    }
    await expectNoUnlocalizedText(page);
    await checkLayout(page);
  });
}

test('each open menu localizes and reflows', async ({ page }) => {
  await signIn(page);
  for (const selector of [
    'header button:first-of-type',
    'header button:last-of-type',
    'nav button',
  ]) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(pseudoUrl(alpha));
    await expect(page.locator('h1')).toBeFocused();
    const trigger = page.locator(selector);
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expectNoUnlocalizedText(page);
    await checkLayout(page);
  }
});

test('a forbidden problem replaces the current screen with the access page', async ({
  page,
  problems,
}) => {
  await signIn(page);
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 403 /,
  );
  await page.route('**/api/v1/health', (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/problem+json',
      json: {
        type: 'https://jointactus.com/problems/forbidden',
        title: 'Forbidden',
        status: 403,
        instance: 'urn:uuid:01920000-0000-7000-8000-000000000072',
      },
    }),
  );
  await page.goto(new URL(alpha + '/test-admin', pseudoUrl()).href);
  await checkPage(page, denied, denied + ' · Synthetic Alpha');
  await page.getByRole('link', { name: 'Go to overview' }).click();
  await overview(page, 'Synthetic Alpha');
});

test('long names still fit at narrow widths and enlarged text', async ({
  page,
}) => {
  await signIn(page);
  const longName = 'Synthetic'.repeat(12);
  await page.route('**/api/v1/orgs/*/me', async (route) => {
    const response = await route.fetch();
    const membership =
      (await response.json()) as components['schemas']['OrgMembership'];
    await route.fulfill({
      response,
      json: {
        ...membership,
        displayName: longName,
        org: { ...membership.org, name: longName },
      },
    });
  });
  await page.goto(appUrl(alpha));
  await expect(page.locator('h1')).toHaveText(longName);
  await checkLayout(page);
});

// A switch between two visible windows produces no visibilitychange.
async function refocusWindow(page: Page) {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });
}

// Hold real, successful replies until the next focus check. A refetch that
// merely joins these requests would accept the old cookie or access policy.
async function holdReplies(
  page: Page,
  paths: string[],
  start: () => Promise<unknown> = () => refocusWindow(page),
) {
  const release = Promise.withResolvers<boolean>();
  const replies = [];
  for (const path of paths) {
    const reply = Promise.withResolvers<number>();
    replies.push(reply.promise);
    await page.route(
      path,
      async (route) => {
        const response = await route.fetch();
        reply.resolve(response.status());
        await release.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
  }
  await start();
  for (const reply of replies) expect(await reply).toBe(200);
  return () => {
    release.resolve(true);
  };
}

test('a second focus replaces pending list and membership replies after revocation', async ({
  page,
  problems,
}) => {
  await signIn(page, MEMBER);
  await overview(page, 'Synthetic Alpha');
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 404 /,
  );
  const list = '**/api/v1/me/orgs';
  const membership = '**/api/v1/orgs/*/me';
  const release = await holdReplies(page, [list, membership]);
  try {
    await setLoginRole('alpha', 'org_admin');
    const refreshed = page.waitForResponse(list);
    const rechecked = page.waitForResponse(membership);
    await refocusWindow(page);
    expect((await refreshed).status()).toBe(200);
    expect((await rechecked).status()).toBe(404);
    await checkPage(page, missing);
    await expect(page.locator('body')).not.toContainText('Alpha');
  } finally {
    release();
    await setLoginRole('alpha', null);
  }
});

async function changeAccount(other: Page) {
  await other.goto(appUrl('/orgs'));
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(other).toHaveURL(appUrl('/sign-in'));
  await signIn(other, MEMBER);
  await overview(other, 'Synthetic Alpha');
}

for (const stage of ['initial load', 'background refresh']) {
  test(
    'focus replaces a pending session probe during ' + stage,
    async ({ page, context }) => {
      const initial = stage === 'initial load';
      if (initial) await signIn(page);
      else await openOrgList(page, 'switcher');

      const release = await holdReplies(
        page,
        ['**/api/v1/session'],
        initial ? () => page.goto(appUrl(alpha)) : undefined,
      );
      try {
        await changeAccount(await context.newPage());
        await refocusWindow(page);
        await expect(
          page.getByRole('button', { name: 'Synthetic Member' }),
        ).toBeVisible();
      } finally {
        release();
      }
      await page.getByRole('button', { name: 'Synthetic Member' }).click();
      await expect(page.getByText(MEMBER)).toBeVisible();
      await expect(page.locator('body')).not.toContainText(OPERATOR);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: /Synthetic Alpha/ }).click();
      await expect(
        page.getByRole('menuitem', { name: /Synthetic Alpha/ }),
      ).toBeVisible();
      await expect(page.locator('body')).not.toContainText('Synthetic Beta');
    },
  );
}

for (const stage of ['initial load', 'organization switch']) {
  test(
    'focus discards a pending membership after revocation during ' + stage,
    async ({ page }) => {
      const initial = stage === 'initial load';
      if (initial) await signIn(page, MEMBER);
      else await openOrgList(page, 'switcher');

      const release = await holdReplies(
        page,
        ['**/api/v1/orgs/*/me'],
        initial
          ? () => page.goto(appUrl(alpha))
          : () =>
              page.getByRole('menuitem', { name: /Synthetic Beta/ }).click(),
      );
      const org = initial ? 'alpha' : 'beta';
      try {
        await setLoginRole(org, initial ? 'org_admin' : 'member');
        const checked = page.waitForResponse('**/api/v1/session');
        await refocusWindow(page);
        expect((await checked).status()).toBe(200);
        await expect(page).toHaveURL(appUrl(initial ? alpha : beta));
        await checkPage(page, missing);
        await expect(page.locator('body')).not.toContainText('Synthetic');
      } finally {
        release();
        await setLoginRole(org, null);
      }
    },
  );
}

async function openOrgList(page: Page, view: string) {
  await signIn(page);
  if (view === 'switcher') {
    await page.getByRole('link', { name: /Synthetic Alpha/ }).click();
    await overview(page, 'Synthetic Alpha');
    await page.getByRole('button', { name: /Synthetic Alpha/ }).click();
  }
  await expect(page.getByText('Synthetic Beta')).toBeVisible();
}

for (const view of ['picker', 'switcher']) {
  test(
    view + ' drops a revoked organization on window focus alone',
    async ({ page }) => {
      await openOrgList(page, view);
      try {
        await setLoginRole('beta', 'member');
        await refocusWindow(page);
        await expect(page.getByText('Synthetic Beta')).toHaveCount(0);
        if (view === 'switcher') {
          await expect(
            page.getByRole('menuitem', { name: /Synthetic Alpha/ }),
          ).toBeVisible();
        } else {
          await expect(
            page.getByRole('link', { name: /Synthetic Alpha/ }),
          ).toBeVisible();
        }
      } finally {
        await setLoginRole('beta', null);
      }
    },
  );

  test(
    view +
      ' discards the previous account when another tab changes the session',
    async ({ page, context }) => {
      await openOrgList(page, view);

      await changeAccount(await context.newPage());

      // Both tabs share the cookie. The first tab receives a successful probe
      // and still has access to Alpha, but only the previous viewer knew Beta.
      const refreshed = page.waitForResponse('**/api/v1/me/orgs');
      if (view === 'switcher') await refocusWindow(page);
      else
        await page.evaluate(() => {
          document.dispatchEvent(
            new Event('visibilitychange', { bubbles: true }),
          );
        });
      expect((await refreshed).status()).toBe(200);
      if (view === 'switcher') {
        await expect(
          page.getByRole('button', { name: 'Synthetic Member' }),
        ).toBeVisible();
        await page.getByRole('button', { name: /Synthetic Alpha/ }).click();
        await expect(
          page.getByRole('menuitem', { name: /Synthetic Alpha/ }),
        ).toBeVisible();
      } else {
        await expect(
          page.getByRole('link', { name: /Synthetic Alpha/ }),
        ).toBeVisible();
      }
      await expect(page.locator('body')).not.toContainText('Synthetic Beta');
      await expect(page.locator('body')).not.toContainText(
        'Synthetic Operator',
      );
    },
  );
}
