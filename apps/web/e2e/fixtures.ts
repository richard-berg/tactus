import { fileURLToPath } from 'node:url';
import { withTestMigrator } from '@tactus/test-db/stack';
import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page } from '@playwright/test';

import { restrictLogin } from './seed.ts';
export { expect };

export async function setLoginRole(
  org: 'alpha' | 'beta',
  role: 'org_admin' | 'member' | null,
) {
  if (!bucketDb) throw new Error('Missing Playwright database');
  await restrictLogin(bucketDb, org, role);
}

// Remove from the worker environment before it launches any browser.
const bucketDb = process.env['TACTUS_E2E_BUCKET_DB'];
if (process.env['TEST_WORKER_INDEX'] !== undefined) {
  delete process.env['TACTUS_E2E_BUCKET_DB'];
}

const HEALTH = '**/api/v1/health';
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

export function appUrl(path = '/'): string {
  return new URL(path, process.env['TACTUS_E2E_URL']).href;
}

export function pseudoUrl(path = '/'): string {
  const url = new URL(path, process.env['TACTUS_E2E_PSEUDO_URL']);
  url.searchParams.set('locale', 'en-XA');
  return url.href;
}

export interface Problems {
  /** CSP violations, console errors, and uncaught exceptions, as they happen. */
  found: string[];
  /** Errors a test causes on purpose, such as an aborted request. */
  expected: RegExp[];
}

export const test = base.extend<{ problems: Problems }>({
  problems: [
    async ({ page }, use) => {
      await resetTestBuckets();
      const problems: Problems = { found: [], expected: [] };
      await page.exposeFunction('reportCspViolation', (text: string) => {
        problems.found.push(text);
      });
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          const report: unknown = Reflect.get(window, 'reportCspViolation');
          if (typeof report === 'function') {
            Reflect.apply(report, window, [
              `CSP ${event.violatedDirective}: ${event.blockedURI}`,
            ]);
          }
        });
      });
      page.on('console', (message) => {
        if (message.type() === 'error') problems.found.push(message.text());
      });
      page.on('pageerror', (error) => {
        problems.found.push(String(error));
      });

      await use(problems);

      expect(
        problems.found.filter(
          (text) => !problems.expected.some((e) => e.test(text)),
        ),
        'CSP violations and console errors',
      ).toEqual([]);
    },
    { auto: true },
  ],
});

// Each test starts with full buckets. The private stack has a single worker
// because tests share its operator account and mailbox across all projects.
async function resetTestBuckets() {
  if (!bucketDb) throw new Error('Missing Playwright database');
  await withTestMigrator(bucketDb, async (db, { rateLimitBucket }) => {
    await db.delete(rateLimitBucket);
  });
}

/** Makes the health check fail on the network until the returned function is called. */
export async function stopApi(
  page: Page,
  problems: Problems,
): Promise<() => Promise<void>> {
  problems.expected.push(/Failed to load resource/);
  await page.route(HEALTH, (route) => route.abort());
  return () => page.unroute(HEALTH);
}

/** The API answers, with an internal error. */
export async function breakApi(page: Page, problems: Problems): Promise<void> {
  problems.expected.push(/Failed to load resource/);
  await page.route(HEALTH, (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'https://jointactus.com/problems/internal-error',
        title: 'Internal error',
        status: 500,
        instance: 'urn:uuid:01920000-0000-7000-8000-000000000070',
      }),
    }),
  );
}

export async function expectAccessible(
  page: Page,
  name: string,
): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(AXE_TAGS)
    .analyze();
  await screenshot(page, name);
  expect(
    violations.map((v) => ({
      rule: v.id,
      targets: v.nodes.map((n) => n.target.join(' ')),
      help: v.helpUrl,
    })),
  ).toEqual([]);
}

export async function screenshot(page: Page, name: string): Promise<void> {
  await page.screenshot({
    path: fileURLToPath(
      new URL(
        `../test-results/screenshots/${name}-${test.info().project.name}.png`,
        import.meta.url,
      ),
    ),
    fullPage: true,
  });
}

/**
 * The visible strings that don't come from the message catalog: run under en-XA, where every
 * catalog string has letters outside ASCII. `data-i18n-exempt` marks data and the product name.
 */
export function unlocalizedText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const localized = (text: string) =>
      // A letter outside ASCII, or no letters at all.
      /[^\P{L}A-Za-z]/u.test(text) || !/\p{L}/u.test(text);
    const rendered = (element: Element) =>
      element.checkVisibility({ checkVisibilityCSS: true });
    const exempt = (element: Element) =>
      element.closest('[data-i18n-exempt], script, style') !== null;
    const found: string[] = [];

    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      const text = node.textContent?.trim() ?? '';
      if (parent && rendered(parent) && !exempt(parent) && !localized(text)) {
        found.push(text);
      }
    }
    for (const element of document.body.querySelectorAll('*')) {
      if (!rendered(element) || exempt(element)) continue;
      for (const name of ['aria-label', 'title', 'alt', 'placeholder']) {
        const value = element.getAttribute(name);
        if (value !== null && !localized(value)) {
          found.push(`${name}="${value}"`);
        }
      }
    }
    return found;
  });
}

export async function expectNoUnlocalizedText(page: Page): Promise<void> {
  expect(await unlocalizedText(page)).toEqual([]);
}

export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
}
