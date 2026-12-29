import { SPA_HEADERS } from '../security-headers.ts';
import type { Page } from '@playwright/test';
import {
  appUrl,
  breakApi,
  expect,
  expectAccessible,
  expectNoHorizontalScroll,
  expectNoUnlocalizedText,
  pseudoUrl,
  screenshot,
  stopApi,
  test,
  unlocalizedText,
  type Problems,
} from './fixtures.ts';

import { signIn } from './signin.ts';

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

const HEALTH = '/test-health';
function healthUrl() {
  return new URL(HEALTH, pseudoUrl()).href;
}
const REACHABLE = 'The server is reachable';
const UNREACHABLE = 'We can’t reach the server right now.';

/** Every page and state, how to reach it, and what shows it has settled. */
const PAGES: {
  name: string;
  path: string;
  prepare: (page: Page, problems: Problems) => Promise<unknown>;
  settled: (page: Page) => Promise<void>;
}[] = [
  {
    name: 'home',
    path: HEALTH,
    prepare: () => Promise.resolve(),
    settled: (page) =>
      expect(page.getByRole('status')).not.toContainText(/…|\.\.\./),
  },
  {
    name: 'home-unreachable',
    path: HEALTH,
    prepare: stopApi,
    settled: (page) => expect(page.getByRole('button')).toHaveCount(2),
  },
  {
    name: 'home-problem',
    path: HEALTH,
    prepare: breakApi,
    settled: (page) =>
      expect(
        page.getByText('01920000-0000-7000-8000-000000000070'),
      ).toBeVisible(),
  },
  {
    name: 'not-found',
    path: '/no/such/page',
    prepare: () => Promise.resolve(),
    settled: (page) => expect(page.getByRole('link')).toHaveCount(2),
  },
];

for (const { name, path, prepare, settled } of PAGES) {
  test.describe(name, () => {
    test('has no axe violations', async ({ page, problems }) => {
      await prepare(page, problems);
      const response = await page.goto(
        path === HEALTH ? healthUrl() : appUrl(path),
      );
      for (const [header, value] of Object.entries(SPA_HEADERS)) {
        expect(response?.headers()[header.toLowerCase()], header).toBe(value);
      }
      await settled(page);
      await expectAccessible(page, name);
    });

    test('shows only localized text', async ({ page, problems }) => {
      await prepare(page, problems);
      await page.goto(pseudoUrl(path));
      await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
      await settled(page);
      await expectNoUnlocalizedText(page);
    });

    test('never scrolls sideways', async ({ page, problems }) => {
      await prepare(page, problems);
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto(path === HEALTH ? healthUrl() : appUrl(path));
      await settled(page);
      await expectNoHorizontalScroll(page);

      await page.setViewportSize({ width: 1280, height: 800 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await expectNoHorizontalScroll(page);
    });
  });
}

test('the localization check sees English text', async ({ page }) => {
  await page.goto(appUrl('/no/such/page'));
  await expect(page.getByRole('heading')).toBeVisible();
  expect(await unlocalizedText(page)).toContain('Page not found');
});

test('the health probe shows that the server is reachable', async ({
  page,
}) => {
  await page.goto(healthUrl());
  await expect(page.getByRole('status')).toHaveText(REACHABLE);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tactus');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('“Try again” recovers once the server is back', async ({
  page,
  problems,
}) => {
  const restore = await stopApi(page, problems);
  await page.goto(healthUrl());
  await expect(page.getByRole('status')).toHaveText(UNREACHABLE);
  const retry = page.getByRole('button', { name: 'Try again' });

  // Still down: the message and the button stay.
  await retry.click();
  await expect(page.getByRole('status')).toHaveText(UNREACHABLE);
  // The button was never removed, so a keyboard user keeps their place.
  await expect(retry).toBeFocused();

  const box = await retry.boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(44);
  expect(box?.width).toBeGreaterThanOrEqual(44);

  await restore();
  await retry.click();
  await expect(page.getByRole('status')).toHaveText(REACHABLE);
  await expect(retry).toBeHidden();
});

test('keyboard: skip link, main, then “Try again”, with a visible ring', async ({
  page,
  problems,
}) => {
  await stopApi(page, problems);
  await page.goto(healthUrl());
  const retry = page.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible();

  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to main content' });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await expect(skip).toHaveCSS('outline-style', 'solid');
  await screenshot(page, 'focus-skip-link');

  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();

  await page.keyboard.press('Tab');
  await expect(retry).toBeFocused();
  await expect(retry).toHaveCSS('outline-style', 'solid');
  await screenshot(page, 'focus-try-again');
});

test('the not-found page is served by the SPA and links home', async ({
  page,
}) => {
  const response = await page.goto(appUrl('/no/such/page'));
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading')).toHaveText('Page not found');
  await page.getByRole('link', { name: 'Go to the home page' }).click();
  await expect(page.getByRole('heading')).toHaveText('Choose an organization');
});

test('the policy is enforced, and a violation is caught', async ({
  page,
  problems,
}) => {
  const response = await page.goto(appUrl());
  const policy = response?.headers()['content-security-policy'];
  expect(policy).toContain("style-src 'self';");
  expect(policy).toContain("require-trusted-types-for 'script'");
  await expect(page.getByRole('heading')).toHaveText('Choose an organization');
  expect(problems.found).toEqual([]);

  problems.expected.push(/CSP|Content Security Policy/);
  await page.evaluate(() => {
    const style = document.createElement('style');
    style.append('body { display: none }');
    document.head.append(style);
  });
  await expect
    .poll(() => problems.found.some((text) => text.startsWith('CSP style-src')))
    .toBe(true);
});

test('inline script and eval are blocked under Trusted Types', async ({
  page,
  problems,
}) => {
  await page.goto(appUrl());
  await expect(page.getByRole('heading')).toHaveText('Choose an organization');
  expect(problems.found).toEqual([]);
  problems.expected.push(
    /CSP|Content Security Policy|TrustedScript|Trusted Types/,
  );
  // Run the probe on a page task, outside DevTools' temporary eval permission.
  const executed = await page.evaluate(
    () =>
      new Promise<boolean>((resolve, reject) =>
        setTimeout(() => {
          try {
            const script = document.createElement('script');
            script.append('window.__csp_probe = true');
            try {
              document.head.append(script);
            } catch (error) {
              if (!(error instanceof TypeError)) throw error;
            }
            try {
              eval('1');
              resolve(true);
              return;
            } catch (error) {
              if (!(error instanceof EvalError || error instanceof TypeError))
                throw error;
            }
            resolve(Reflect.has(window, '__csp_probe'));
          } catch (error) {
            reject(
              error instanceof Error
                ? error
                : new Error('unexpected CSP probe failure'),
            );
          }
        }, 0),
      ),
  );
  expect(executed).toBe(false);
  await expect
    .poll(() => problems.found.some((text) => text.startsWith('CSP ')))
    .toBe(true);
});
