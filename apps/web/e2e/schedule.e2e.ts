import type { Page } from '@playwright/test';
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

const path = '/o/synthetic-chorale/schedule';
const fixtureSeason = '2026-27';
const concert = '2026-27 Concert 1';
const overnight = 'Overnight rehearsal';
const production = (page: Page) =>
  page.getByRole('link', { name: new RegExp(concert) });
const repeatedHour = (page: Page) =>
  page.getByRole('link', { name: new RegExp(overnight) });

async function keyboardOrder(page: Page) {
  const heading = page.locator('h1');
  await expect(heading).toBeFocused();
  for (const control of await page.locator('main select, main a').all()) {
    await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
  }
}

async function chooseFixtureSeason(page: Page) {
  await page
    .getByRole('main')
    .getByRole('combobox')
    .selectOption({ label: fixtureSeason });
}

async function enter(page: Page, date: string, button = 'As of…') {
  await page.getByRole('button', { name: button, exact: true }).click();
  await page.locator('input[type=date]').fill(date);
  await page.locator('input[type=time]').fill('10:00');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(page.getByRole('region')).toContainText('Read-only');
}

test.describe('London viewer', () => {
  test.use({ timezoneId: 'Europe/London' });
  test('season choices, standalone dates and time travel through the summer gap', async ({
    page,
  }) => {
    await signIn(page);
    await page.goto(appUrl(path));
    const select = page.getByRole('combobox', { name: 'Season' });
    const chosen = select.locator('option:checked');
    await expect(select.locator('option')).toHaveText([
      '2027-28',
      '2026-27',
      '2025-26',
    ]);
    const liveSeason = await select.inputValue();
    await enter(page, '2026-10-31');
    await expect(chosen).toHaveText(fixtureSeason);
    await expect(production(page)).toContainText('Confirmed');
    await expect(production(page)).toContainText('7 events');
    await expect(
      page.getByRole('link', { name: /2026-27 Gig 1/ }),
    ).toContainText('1 event');
    const weekend = page.getByRole('link', { name: /Choir weekend/ });
    await expect(weekend).toContainText('All day');
    await expect(weekend).toContainText('Nov 7, 2026 – Nov 8, 2026');
    await expect(weekend).not.toContainText('your time');
    await expectAccessible(page, 'schedule');
    await keyboardOrder(page);
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(production(page).getByText('Confirmed')).toBeVisible();
    await select.selectOption({ label: '2027-28' });
    await expect(page.getByText('Proposed', { exact: true })).toBeVisible();
    await expect(page.getByText('Polling', { exact: true })).toBeVisible();
    await select.selectOption({ label: '2025-26' });
    await expect(
      page
        .getByRole('link', { name: /2025-26 Concert 1/ })
        .getByText('Completed'),
    ).toBeVisible();
    await page.emulateMedia({ forcedColors: 'none' });
    await chooseFixtureSeason(page);
    await enter(page, '2026-08-20', 'Change');
    await expect(chosen).toHaveText('2025-26');
    await page.getByRole('button', { name: 'Exit', exact: true }).click();
    await expect(select).toHaveValue(liveSeason);
  });
  test('production months, cancellation, performance and event details across the repeated hour', async ({
    page,
  }) => {
    await signIn(page);
    await page.goto(appUrl(path));
    await enter(page, '2026-10-31');
    await chooseFixtureSeason(page);
    await production(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('h1')).toHaveText(concert);
    await expect(page.locator('main h2')).toHaveText(['Upcoming', 'Past']);
    await expect(page.locator('main h3')).toHaveText([
      'November 2026',
      'January 2027',
      'February 2027',
      'October 2026',
    ]);
    const cancelled = page.getByRole('link', { name: /Open rehearsal/ });
    await expect(cancelled).toContainText('Cancelled');
    await expect(cancelled.getByText('Open rehearsal')).toHaveCSS(
      'text-decoration-line',
      'line-through',
    );
    await expect(page.getByRole('link', { name: /Retreat/ })).toContainText(
      'Counts 2×',
    );
    const performance = page.getByRole('link', { name: /Performance/ });
    await expect(performance).toContainText('Concert');
    await expect(performance).toContainText('Call 6:30 PM EST');
    const timed = page.locator('main li a');
    await expect(timed).toHaveCount(7);
    for (const row of await timed.all())
      await expect(row).toContainText('your time');
    const event = repeatedHour(page);
    await expect(event).toContainText('Call 1:00 AM EDT (5:00 AM your time)');
    await expect(event).toContainText(
      '1:30 AM EDT – 1:30 AM EST (5:30 AM – 6:30 AM your time)',
    );
    await expectAccessible(page, 'production');
    await keyboardOrder(page);
    await page.emulateMedia({ forcedColors: 'active' });
    await expect(event.getByText('Tentative')).toBeVisible();
    await expect(cancelled.getByText('Cancelled')).toBeVisible();
    for (const row of await timed.all())
      await expect(row.getByText(/^(Rehearsal|Concert)$/).last()).toBeVisible();
    await page.emulateMedia({ forcedColors: 'none' });
    await event.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('h1')).toHaveText(overnight);
    await expect(page.locator('dl')).toContainText('1:30 AM EDT – 1:30 AM EST');
    await expect(page.locator('dl')).toContainText('Synthetic Hall');
    await expect(page.getByText('Schedule changed Oct 31, 2026')).toBeVisible();
    await expectAccessible(page, 'event');
    await keyboardOrder(page);
  });
});

test.describe('local viewer', () => {
  test.use({ timezoneId: 'America/New_York' });
  test('the event zone is shown once when it matches the device', async ({
    page,
  }) => {
    await signIn(page, 'judy.conley.15@synthetic-chorale.example.test');
    await page.goto(appUrl(path));
    await chooseFixtureSeason(page);
    await production(page).click();
    await expect(repeatedHour(page)).toContainText('1:30 AM EDT – 1:30 AM EST');
    await expect(page.locator('main')).not.toContainText('your time');
    await repeatedHour(page).click();
    await expect(page.locator('dl')).toContainText('Call 1:00 AM EDT');
    await expect(page.locator('dl')).not.toContainText('your time');
  });
});

test('all three schedule screens localize and reflow with enlarged text', async ({
  page,
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 640 });
  let url = path;
  for (const name of [concert, overnight, null]) {
    await page.goto(pseudoUrl(url));
    if (url === path) await chooseFixtureSeason(page);
    const target = name
      ? page.getByRole('link', { name: new RegExp(name) })
      : page.locator('dl');
    await expect(target).toBeVisible();
    await expectNoUnlocalizedText(page);
    await expectNoHorizontalScroll(page);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await expectNoHorizontalScroll(page);
    if (name) {
      const href = await target.getAttribute('href');
      if (!href) throw new Error('Missing schedule link');
      url = href;
    }
  }
});
