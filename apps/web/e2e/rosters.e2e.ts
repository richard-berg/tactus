import type { components } from '@tactus/api-client';
import type { Page } from '@playwright/test';
import {
  appUrl,
  denyAccess,
  expect,
  expectAccessible,
  expectNoHorizontalScroll,
  expectNoUnlocalizedText,
  holdReplies,
  pseudoUrl,
  refocusWindow,
  screenshot,
  setCapabilities,
  test,
} from './fixtures.ts';
import { signIn } from './signin.ts';

const concert = '2026-27 Concert 1';
const manager = 'judy.conley.15@synthetic-chorale.example.test';
async function production(page: Page, email?: string) {
  await signIn(page, email);
  await page.goto(appUrl('/o/synthetic-chorale/schedule'));
  await page
    .getByRole('combobox', { name: 'Season' })
    .selectOption({ label: '2026-27' });
  await page.getByRole('link', { name: new RegExp(concert) }).click();
  await expect(page.locator('h1')).toHaveText(concert);
}

async function historic(page: Page) {
  await page.getByRole('button', { name: 'As of…', exact: true }).click();
  await page.locator('input[type=date]').fill('2026-10-31');
  await page.locator('input[type=time]').fill('10:00');
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(page.getByText(/Read-only/).first()).toBeVisible();
}

test('roster uses effective parts, organization states and date disclosures', async ({
  page,
}) => {
  await production(page);
  await historic(page);
  await page.getByRole('link', { name: 'Roster', exact: true }).click();
  await expect(page.locator('h1')).toHaveText(concert + ' roster');
  const main = page.locator('main');
  await expect(main).toContainText('10 on the roster · 1 candidate · 1 off');
  const soprano = main.locator('section').filter({
    has: page.getByRole('heading', { name: 'Soprano', exact: true }),
  });
  await expect(soprano.locator('h3')).toHaveText(['Soprano 1', 'Soprano 2']);
  const member = main.locator('li').filter({ hasText: 'Judy Cónley' });
  await expect(member).toContainText('Yes');
  await expect(main).toContainText('(section changed for this production)');
  const off = main.getByText('Off the roster (1)');
  await expect(off).toBeVisible();
  await expect(main.getByText('George Boyer')).toBeHidden();
  await expectNoHorizontalScroll(page);
  await expectAccessible(page, 'roster');
  await member.getByText('Different on 1 date').click();
  await expect(member).toContainText('Jan 25, 2027');
  await off.click();
  await expect(main.getByText('George Boyer')).toBeVisible();
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(member.getByText('Yes')).toBeVisible();
  await page.goto(pseudoUrl(new URL(page.url()).pathname));
  await expect(main.locator('summary').first()).toBeVisible();
  await expectNoUnlocalizedText(page);
  await expectNoHorizontalScroll(page);
});

test('attendance has accessible scoped headers, a keyboard scroll region, and historical cells', async ({
  page,
}) => {
  await production(page);
  await page.getByRole('link', { name: 'Attendance', exact: true }).click();
  await expect(page.locator('h1')).toHaveText(concert + ' attendance');
  const region = page.getByRole('region', { name: 'Attendance' });
  const table = region.getByRole('table');
  await expect(table.locator('caption')).toContainText(concert + ' as of');
  await expect(table.locator('thead th[scope=col]')).toHaveCount(8);
  await expect(table.locator('tbody th[scope=row]')).toHaveCount(12);
  await expect(table.locator('th[scope=colgroup]').first()).toHaveAttribute(
    'colspan',
    '8',
  );
  await expect(table.locator('th:not([scope])')).toHaveCount(0);
  await expect(
    table
      .locator('thead th')
      .filter({ hasText: 'Cancelled' })
      .locator('.line-through'),
  ).toHaveCSS('text-decoration-line', 'line-through');
  await expect(
    table.getByRole('cell', { name: /No attendance: cancelled/ }).first(),
  ).toHaveText('—');
  const grant = table.getByRole('cell', {
    name: /Grant Dejesus, Nov 1 Rehearsal:/,
  });
  await expect(grant).toMatchAriaSnapshot(
    `- 'cell "Grant Dejesus, Nov 1 Rehearsal: Present, RSVP yes"'`,
  );
  await expect(grant.locator('abbr [aria-hidden]')).toHaveText('Pre');
  await expect(grant.getByText('Y', { exact: true })).toBeVisible();
  await expect(
    table.getByRole('cell', { name: /Judy Cónley, Nov 1 Rehearsal:/ }),
  ).toContainText('(leave)');
  await expect(
    table.getByRole('cell', { name: /Judy Cónley, Jan 25 Rehearsal:/ }),
  ).toHaveClass(/text-muted/);
  await expect(table.getByText('Unmarked').first()).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectAccessible(page, 'attendance');
  await page.locator('h1').focus();
  await page.keyboard.press('Tab');
  await expect(region).toBeFocused();
  const left = await table
    .locator('th[scope=row]')
    .first()
    .evaluate((e) => e.getBoundingClientRect().left);
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
  }
  await expect
    .poll(() => region.evaluate((e) => Math.min(e.scrollLeft, e.scrollTop)))
    .toBeGreaterThan(80);
  expect(
    await table
      .locator('th[scope=row]')
      .first()
      .evaluate((e) => e.getBoundingClientRect().left),
  ).toBeCloseTo(left, 0);
  expect(
    await region.evaluate(
      (e) => e.querySelector('thead th')?.getBoundingClientRect().top,
    ),
  ).toBeCloseTo(
    await region.evaluate((e) => e.getBoundingClientRect().top + 1),
    0,
  );
  // Align the first non-cancelled date with the sticky name column
  // for a reproducible screenshot after the keyboard assertions.
  await region.evaluate((e) => {
    const columns = e.querySelectorAll('thead th');
    const first = e.querySelector('th[scope=row]');
    const width = columns[1]?.getBoundingClientRect().width;
    if (first && width)
      e.scrollTo({
        left: width,
        top:
          e.scrollTop +
          first.getBoundingClientRect().top -
          e.getBoundingClientRect().top -
          (columns[0]?.getBoundingClientRect().height ?? 0) -
          1,
      });
  });
  await screenshot(page, 'attendance-scrolled');
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(grant.getByText('Y', { exact: true })).toBeVisible();
  await expect(grant.locator('abbr')).toBeVisible();
  await expect(table.getByText('Unmarked').first()).toBeVisible();
  await page.emulateMedia({ forcedColors: 'none' });
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith('/attendance') &&
      r.request().headers()['tactus-as-of'] === '2026-10-31T14:00:00Z',
  );
  await historic(page);
  // Leave was approved at 12:34 UTC. The read contract includes it at 14:00,
  // but the upcoming event still shows only intent, including to assistive technology.
  const snapshot: unknown = await (await response).json();
  expect(snapshot).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({
        displayName: 'Judy Cónley',
        cells: expect.arrayContaining([
          expect.objectContaining({ attendanceSource: 'leave', rsvp: 'no' }),
        ]),
      }),
    ]),
  });
  await expect(
    table.getByRole('cell', { name: /Judy Cónley, Nov 1 Rehearsal:/ }),
  ).toHaveAccessibleName('Judy Cónley, Nov 1 Rehearsal: RSVP no');
  await expect(grant).toHaveAccessibleName(
    'Grant Dejesus, Nov 1 Rehearsal: RSVP yes',
  );
  await expect(table.getByText('Unmarked')).toHaveCount(0);
  await expect(table.locator('abbr')).toHaveCount(0);
  await expect(
    page.getByText('Upcoming events show RSVPs only.'),
  ).toBeVisible();
  await page.goto(pseudoUrl(new URL(page.url()).pathname));
  await expect(page.locator('table')).toBeVisible();
  await expectNoUnlocalizedText(page);
  await expectNoHorizontalScroll(page);
});

test('an unmarked rehearsal still announces the original expectation after someone leaves the roster', async ({
  page,
}) => {
  await production(page);
  await page.route(
    '**/api/v1/orgs/*/productions/*/attendance',
    async (route) => {
      const response = await route.fetch();
      const grid =
        (await response.json()) as components['schemas']['AttendanceGrid'];
      const rehearsal = grid.events.find(
        (e) => e.title === 'Overnight rehearsal',
      );
      const cell = grid.rows
        .find((r) => r.displayName === 'Crystal Buchanan')
        ?.cells.find((c) => c.eventId === rehearsal?.id);
      if (!cell?.unmarked) throw new Error('Missing unmarked rehearsal');
      // Reproduce the off-roster snapshot and event-start expectation in rosters.test.ts.
      cell.rosterCategory = 'off_roster';
      grid.asOf = '2026-11-02T15:00:00Z';
      await route.fulfill({ response, json: grid });
    },
  );
  await page.getByRole('link', { name: 'Attendance', exact: true }).click();
  const cell = page.getByRole('cell', {
    name: /Crystal Buchanan, Nov 1 Rehearsal:/,
  });
  await expect(cell).toHaveText('Unmarked');
  await expect(cell).toHaveClass(/text-muted/);
  await expect(cell).toHaveAccessibleName(
    /Unmarked \(expected at event start\), Off the roster as of Nov 2, 2026.*10:00\s*AM$/,
  );
  await expect(
    page.getByRole('cell', { name: /Judy Cónley, Jan 25 Rehearsal:/ }),
  ).toHaveAccessibleName(/Not on the roster for this date$/);
});

test('a member managing one production can open only its roster and attendance', async ({
  page,
}) => {
  await signIn(page, manager);
  await page.goto(appUrl('/o/synthetic-chorale/schedule'));
  await page
    .getByRole('combobox', { name: 'Season' })
    .selectOption({ label: '2026-27' });
  const other = await page
    .getByRole('link', { name: /2026-27 Gig 1/ })
    .getAttribute('href');
  if (!other) throw new Error('Missing second production');
  await page.getByRole('link', { name: new RegExp(concert) }).click();
  await expect(page.locator('h1')).toHaveText(concert);
  const assigned = page.url();
  for (const name of ['Roster', 'Attendance']) {
    await page.getByRole('link', { name, exact: true }).click();
    await expect(page.locator('h1')).toHaveText(
      concert + ' ' + name.toLowerCase(),
    );
    await page.goto(assigned);
  }
  await page.goto(appUrl(other));
  await expect(page.locator('h1')).toHaveText('2026-27 Gig 1');
  await expect(
    page.getByRole('link', { name: /^(Roster|Attendance)$/ }),
  ).toHaveCount(0);
  const reads: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/') && /\/(roster|attendance)$/.test(path))
      reads.push(path);
  });
  for (const child of ['roster', 'attendance']) {
    await page.goto(appUrl(other + '/' + child));
    await expect(page.locator('h1')).toHaveText(
      "You don't have access to this page",
    );
  }
  expect(reads).toEqual([]);

  await setCapabilities(page, []);
  await page.goto(assigned);
  await expect(page.locator('h1')).toHaveText(concert);
  await expect(page.getByRole('link', { name: /Season/ })).toHaveCount(0);
  await page.getByRole('link', { name: /Overnight rehearsal/ }).click();
  await expect(page.locator('h1')).toHaveText('Overnight rehearsal');
  await page.goto(assigned + '/roster');
  await expect(page.locator('h1')).toHaveText(concert + ' roster');
});

for (const resource of ['production', 'event']) {
  test(
    'a second focus replaces pending ' + resource + ' access after revocation',
    async ({ page, problems }) => {
      await production(page, manager);
      await setCapabilities(page, []);
      await page.reload();
      await expect(page.locator('h1')).toHaveText(concert);
      if (resource === 'event') {
        await page.getByRole('link', { name: /Overnight rehearsal/ }).click();
        await expect(page.locator('h1')).toHaveText('Overnight rehearsal');
      }

      const detail = '**/api/v1/orgs/*/' + resource + 's/*';
      const release = await holdReplies(page, [detail]);
      try {
        // The viewer retains the same login and membership. Only the
        // production-specific grant has been revoked since the held 200.
        await denyAccess(page, problems, detail);
        const membership = page.waitForResponse('**/api/v1/orgs/*/me');
        const recheck = page.waitForResponse(detail);
        await refocusWindow(page);
        expect((await membership).status()).toBe(200);
        expect((await recheck).status()).toBe(403);
        await expect(page.locator('h1')).toHaveText(
          "You don't have access to this page",
        );
      } finally {
        release();
      }
      await expect(page.locator('main')).not.toContainText(concert);
      await expect(
        page.getByRole('link', { name: 'Go to overview' }),
      ).toBeVisible();
    },
  );
}

test('a production from another organization is not found on either direct route', async ({
  page,
  problems,
}) => {
  await production(page);
  const foreign = new URL(page.url()).pathname.replace(
    'synthetic-chorale',
    'synthetic-alpha',
  );
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 404 /,
  );
  for (const child of ['roster', 'attendance']) {
    await page.goto(appUrl(foreign + '/' + child));
    await expect(page.locator('h1')).toHaveText('Page not found');
  }
});
