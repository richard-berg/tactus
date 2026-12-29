import type { components } from '@tactus/api-client';
import type { Page } from '@playwright/test';
import {
  appUrl,
  expect,
  expectAccessible,
  expectNoHorizontalScroll,
  expectNoUnlocalizedText,
  holdReplies,
  pseudoUrl,
  refocusWindow,
  setCapabilities,
  test,
} from './fixtures.ts';
import { signIn } from './signin.ts';

const directory = '/o/synthetic-chorale/people';
const member = 'Judy Cónley';
const address = 'judy.conley.15@synthetic-chorale.example.test';
const card = (page: Page) =>
  page.getByRole('link', { name: new RegExp(member) });
const cards = (page: Page) => page.locator('main li a');

async function reflow(page: Page) {
  await page.setViewportSize({ width: 320, height: 640 });
  await expectNoHorizontalScroll(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await expectNoHorizontalScroll(page);
}

test('directory walks all pages, announces local filters and opens profiles in keyboard order', async ({
  page,
}) => {
  await signIn(page);
  // Force a real multi-page read even on the tiny fixture.
  const waiting = Promise.withResolvers<boolean>();
  await page.route('**/api/v1/orgs/*/people*', async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith('/people')) return route.continue();
    if (url.searchParams.has('cursor')) await waiting.promise;
    url.searchParams.set('limit', '10');
    await route.continue({ url: url.href });
  });
  await page.goto(appUrl(directory));
  const count = page.locator('main [role=status]');
  try {
    await expect(count).toHaveText('Loading people… 10');
    await expectAccessible(page, 'people-loading');
  } finally {
    waiting.resolve(true);
  }
  await expect(count).toHaveText('12 people');
  await expect(page.locator('main li a > bdi:first-of-type')).toHaveText([
    'Gary Barron',
    'Jeffrey Bonner',
    'Katie Bonner',
    'George Boyer',
    'Carmen Bradshaw',
    'Crystal Buchanan',
    'Morgan Carr',
    member,
    'Howard Dawson',
    'Grant Dejesus',
    'Gordon Everett',
    'Norma Figueroa',
  ]);
  await expectAccessible(page, 'people');
  const show = page.getByRole('combobox', { name: 'Show', exact: true });
  await show.selectOption({ label: 'Everyone' });
  await expect(count).toHaveText('26 people');
  await expect(cards(page)).toHaveCount(26);
  await expect(
    page.getByRole('link', { name: /Marian Calhoun/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: /Margaret Faulkner/ }),
  ).toBeVisible();
  const search = page.getByRole('searchbox', { name: 'Search by name' });
  await search.fill('ONLE');
  await expect(count).toHaveText('1 person');
  await expect(count).toHaveAttribute('aria-live', 'polite');
  await expect(card(page)).toBeVisible();
  await search.fill('no match');
  await expect(count).toHaveText('0 people');
  await expectAccessible(page, 'people-empty');
  await search.fill('');
  const filter = page.getByRole('combobox', { name: 'Section', exact: true });
  await filter.selectOption({ label: 'Soprano' });
  await expect(cards(page)).toHaveCount(4);
  await expect(card(page)).toContainText('Soprano 2');
  await filter.selectOption({ label: 'Soprano: S2' });
  await expect(cards(page)).toHaveCount(2);
  await filter.selectOption({ label: 'All sections' });
  await show.selectOption({ label: 'People in a section now' });
  await page.locator('h1').focus();
  for (const control of [search, filter, show, ...(await cards(page).all())]) {
    await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
  }
  await card(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('h1')).toHaveText(member);
  await expect(page.locator('h1')).toBeFocused();
  const main = page.locator('main');
  await expect(main).toContainText('she/her');
  await expect(main).toContainText('Soprano 2');
  await expect(main).toContainText('September 2026 – now');
  await expect(main).toContainText('Alto 1');
  await expect(main).toContainText('No positions');
  for (const name of ['Board', 'Chorus Emails', 'Social Emails'])
    await expect(main.getByText(name, { exact: true })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Contact' })).toBeVisible();
  await expect(main.locator('a[href^="mailto:"]')).toHaveAttribute(
    'href',
    'mailto:' + address,
  );
  await expect(main.locator('a[href^="tel:"]')).toHaveAttribute(
    'href',
    'tel:5550146',
  );
  await expect(main).toContainText('73 Example Lane');
  await expect(main).toContainText('August 5');
  await expect(main).not.toContainText('1990');
  await expectAccessible(page, 'person');
});

test('a member may browse but sees no profile contact data', async ({
  page,
}) => {
  await signIn(page, address);
  await page.goto(appUrl(directory));
  await card(page).click();
  await expect(page.locator('h1')).toHaveText(member);
  await expect(page.getByRole('heading', { name: 'Contact' })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(address);
  await expectAccessible(page, 'person-member');
});

test('a scoped leader sees an empty list described in terms of visibility', async ({
  page,
}) => {
  await signIn(page, address);
  // Model the scoped leader's org capabilities with a real profile response
  // that hides the person's production entries.
  await setCapabilities(page, ['people:read', 'rosters:read']);
  await page.goto(appUrl(directory));
  await card(page).click();
  await expect(
    page.getByRole('heading', { name: 'Productions' }),
  ).toBeVisible();
  await expect(page.getByText('No visible productions.')).toBeVisible();
  await page.goto(pseudoUrl(new URL(page.url()).pathname));
  await expect(page.locator('h1')).toHaveText(member);
  await expectNoUnlocalizedText(page);
});

test('a second focus hides profile productions after the person leaves the leader’s group', async ({
  page,
}) => {
  await signIn(page);
  await setCapabilities(page, ['people:read', 'rosters:read']);
  await page.goto(appUrl(directory));
  await card(page).click();
  const concert = page.getByRole('link', { name: '2026-27 Concert 1' });
  await expect(concert).toBeVisible();

  const profile = '**/api/v1/orgs/*/people/*';
  const release = await holdReplies(page, [profile]);
  try {
    // Only this person's roster visibility changes. The same viewer can
    // still read the profile, and the membership summary stays unchanged.
    await page.route(profile, async (route) => {
      const response = await route.fetch();
      const person =
        (await response.json()) as components['schemas']['PersonDetail'];
      await route.fulfill({ response, json: { ...person, productions: [] } });
    });
    const recheck = page.waitForResponse(profile);
    await refocusWindow(page);
    expect((await recheck).status()).toBe(200);
    await expect(page.getByText('No visible productions.')).toBeVisible();
  } finally {
    release();
  }
  await expect(page.locator('h1')).toHaveText(member);
  await expect(concert).toHaveCount(0);
});

test('time travel changes the card and hides the future of the selected person', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(directory));
  await expect(card(page)).toContainText('Soprano 2');
  await page.getByRole('button', { name: 'As of…' }).click();
  await page.locator('input[type=date]').fill('2026-08-19');
  await page.locator('input[type=time]').fill('14:00');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(page.getByRole('region')).toContainText('Read-only');
  await expect(card(page)).toContainText('Alto 1');
  await card(page).click();
  const main = page.locator('main');
  await expect(main).toContainText('September 2025 – now');
  await expect(main).not.toContainText('Soprano 2');
  await page.getByRole('button', { name: 'Exit', exact: true }).click();
  await expect(main).toContainText('Soprano 2');
  await expect(main).toContainText('September 2026 – now');
});

test('directory and profile localize and reflow at 320 pixels with enlarged text', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(pseudoUrl(directory));
  await expect(card(page)).toBeVisible();
  await expectNoUnlocalizedText(page);
  await reflow(page);
  const href = await card(page).getAttribute('href');
  if (!href) throw new Error('Missing profile link');
  await page.goto(pseudoUrl(href));
  await expect(page.locator('h1')).toHaveText(member);
  await expectNoUnlocalizedText(page);
  await reflow(page);
});
