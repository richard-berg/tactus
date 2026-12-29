import type { Page } from '@playwright/test';
import { ORG_A } from '@tactus/test-db/fixtures';
import { z } from 'zod';
import {
  appUrl,
  denyAccess,
  expect,
  expectAccessible,
  expectNoHorizontalScroll,
  expectNoUnlocalizedText,
  pseudoUrl,
  setCapabilities,
  setLoginRole,
  test,
} from './fixtures.ts';
import { messagesTo } from './mail.ts';
import { LIVE_ADMIN, MEMBER } from './seed.ts';
import { signIn } from './signin.ts';

const root = '/o/synthetic-chorale/admin/evaluation/';
const outbox = root + 'outbox';
const allowlist = root + 'allowlist';
const asOf = '2026-11-01T04:30:00Z';
const replayTime = 'Replay as of Nov 1, 2026, 12:30 AM';
const address = 'op@test.example';
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
const row = z.object({ id: z.uuid() });
const named = row.extend({ name: z.string() });

async function apiPath(page: Page) {
  const orgs = await page.request.get(appUrl('/api/v1/me/orgs'));
  const items = z
    .object({ items: z.array(row.extend({ slug: z.string() })) })
    .parse(await orgs.json()).items;
  const org = items.find((item) => item.slug === 'synthetic-chorale');
  if (!org) throw new Error('Missing synthetic choir');
  return appUrl('/api/v1/orgs/' + org.id + '/');
}

async function post(page: Page, path: string, data: Record<string, unknown>) {
  const response = await page.request.post(path, {
    data,
    headers: { Origin: new URL(appUrl()).origin },
  });
  expect(response.ok()).toBe(true);
  return response.json() as Promise<unknown>;
}

async function past(page: Page) {
  await page.locator('dialog[open] input[type=date]').fill('2026-11-01');
  await page.locator('dialog[open] input[type=time]').fill('00:30');
}
async function travel(page: Page) {
  await button(page, 'As of…').click();
  await past(page);
  await button(page, 'View').click();
  await expect(page.getByRole('region')).toContainText('Read-only');
}

async function chooseWeeklyReplay(page: Page) {
  await button(page, 'Replay a run').click();
  const dialog = page.getByRole('dialog');
  await dialog
    .getByRole('combobox', { name: 'Kind' })
    .selectOption('reminder_rule');
  await dialog
    .getByRole('combobox', { name: 'Target' })
    .selectOption({ label: 'Weekly update (inactive)' });
  await past(page);
}

test.use({ timezoneId: 'UTC' });

test('the gate sends only to Mailpit, the outbox paginates, and captured markup and URLs stay inert', async ({
  page,
}) => {
  await signIn(page);
  const api = await apiPath(page);
  const orgPersonId = z
    .object({ orgPersonId: z.uuid() })
    .parse(await (await page.request.get(api + 'me')).json()).orgPersonId;
  const send = () =>
    post(page, api + 'message-templates/test-send', {
      template: {
        kind: 'recurring',
        subject: 'Synthetic choir update',
        body: 'Hello {{ recipient.first_name }}',
      },
      orgPersonId,
    });
  const before = await messagesTo(address);
  expect(await send()).toMatchObject({ outcome: 'captured' });
  const entry = row.parse(
    await post(page, api + 'mail-allowlist', { address }),
  );
  try {
    expect(await send()).toMatchObject({ outcome: 'sent' });
    await expect.poll(() => messagesTo(address)).toBe(before + 1);
  } finally {
    const removed = await page.request.delete(
      api + 'mail-allowlist/' + entry.id,
      { headers: { Origin: new URL(appUrl()).origin } },
    );
    expect(removed.status()).toBe(204);
  }
  const rules = z
    .object({ items: z.array(named) })
    .parse(await (await page.request.get(api + 'reminder-rules')).json());
  const weekly = rules.items.find((rule) => rule.name === 'Weekly update');
  expect(
    await post(page, api + 'replays', {
      target: { kind: 'reminder_rule', id: weekly?.id },
      asOf,
    }),
  ).toMatchObject({ outcome: 'captured' });
  const captures = z
    .object({
      items: z.array(
        row.extend({
          subject: z.string(),
          originId: z.uuid().nullable(),
          origin: z.string(),
        }),
      ),
    })
    .parse(await (await page.request.get(api + 'captured-mail')).json()).items;
  const report = captures.find((item) => item.subject === 'Synthetic report');
  if (!report?.originId) throw new Error('Missing report capture');
  const requests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).hostname === 'tracker.example')
      requests.push(request.url());
  });
  await page.route('**/api/v1/orgs/*/captured-mail*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/captured-mail'))
      url.searchParams.set('limit', '2');
    await route.continue({ url: url.href });
  });
  await page.goto(appUrl(outbox));
  const rows = page.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  const links = page.locator('tbody a');
  const hrefs = () =>
    links.evaluateAll((items) =>
      items.map((item) => item.getAttribute('href')),
    );
  expect(await hrefs()).toEqual(
    captures.slice(0, 2).map((item) => outbox + '/' + item.id),
  );
  await button(page, 'Load more').click();
  await expect(rows).toHaveCount(4);
  expect(await hrefs()).toEqual(
    captures.slice(0, 4).map((item) => outbox + '/' + item.id),
  );
  await expect(rows.filter({ hasText: replayTime }).first()).toBeVisible();
  await expectAccessible(page, 'evaluation-outbox');
  const origin = page.getByRole('combobox', { name: 'Origin' });
  await origin.selectOption('notification');
  await expect(rows.first()).toContainText('Synthetic choir update');
  await expect(rows.first()).toContainText('Not allowlisted');
  await origin.selectOption('report');
  // Earlier projects may already have replayed reports after the fixture.
  await expect(rows.first()).toContainText('Report');
  const reportIndex = captures
    .filter((item) => item.origin === 'report')
    .indexOf(report);
  async function loadReport() {
    for (let i = 2; i <= reportIndex; i += 2) {
      await button(page, 'Load more').click();
      await expect(rows.nth(i)).toBeVisible();
    }
  }
  await loadReport();
  await expect(
    page.getByRole('link', { name: 'Synthetic report', exact: true }),
  ).toBeVisible();
  const live = await hrefs();
  await travel(page);
  await expect(page.locator('main')).toContainText(
    'The outbox shows all captures',
  );
  await loadReport();
  const link = page.getByRole('link', {
    name: 'Synthetic report',
    exact: true,
  });
  await expect(link).toBeVisible();
  expect(await hrefs()).toEqual(live);
  await link.click();
  await expect(page.locator('h1')).toHaveText('Captured message');
  const detail = page.getByRole('article');
  for (const field of [
    'reports@example.test',
    'director@cantori.example',
    'member@example.test',
    'Synthetic report',
    'Jan 19, 2027, 7:00 PM',
    'Not allowlisted',
    'Report',
    report.originId,
    'Auto-Submitted',
    'auto-generated',
    "Links in captured mail aren't clickable here.",
  ])
    await expect(detail).toContainText(field);
  await expect(detail.locator('section pre')).toHaveText(
    'See https://cantori.example/rehearsal for details.',
  );
  await expect(detail.locator('details pre')).toBeHidden();
  await detail.getByText('HTML source').click();
  await expect(detail.locator('details pre')).toHaveText(
    '<img src=https://tracker.example/p.gif><script>window.tracked=true</script>',
  );
  await expect(detail.locator('a,img,script,iframe')).toHaveCount(0);
  await expectAccessible(page, 'evaluation-message');
  expect(requests).toEqual([]);
});

test('allowlist normalizes additions, handles duplicates and field errors, confirms removal and locks edits in time travel', async ({
  page,
  problems,
}) => {
  await signIn(page);
  await page.goto(appUrl(allowlist));
  const input = page.getByRole('textbox', { name: 'Email address' });
  const note = page.getByRole('textbox', { name: 'Note (optional)' });
  const add = button(page, 'Add address');
  const entry = page.locator('main li').filter({ hasText: address });
  await input.fill('Op@Test.Example ');
  await expect(note).toHaveAttribute('maxlength', '200');
  await note.fill('Synthetic operator');
  await add.click();
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('Synthetic operator');
  await expect(entry).toContainText('Added');
  await input.fill(address);
  await add.click();
  await expect(page.locator('main [role=status]')).toHaveText(
    'Already on the allowlist',
  );
  await expect(entry).toHaveCount(1);
  await expectAccessible(page, 'evaluation-allowlist');
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 422 /,
  );
  await input.fill('invalid-synthetic-input');
  const rejected = page.waitForResponse('**/mail-allowlist');
  await add.click();
  const response = await rejected;
  expect(response.status()).toBe(422);
  expect(await response.text()).not.toContain('invalid-synthetic-input');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toHaveText(
    'Enter a valid email address.',
  );
  await travel(page);
  for (const control of [add, entry.getByRole('button')]) {
    await expect(control).toBeDisabled();
    await expect(control).toHaveAccessibleDescription(
      'Exit time travel to make changes.',
    );
  }
  await button(page, 'Exit').click();
  await entry.getByRole('button').click();
  await expect(button(page, 'Cancel')).toBeFocused();
  await button(page, 'Cancel').click();
  await expect(entry).toHaveCount(1);
  await entry.getByRole('button').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(entry).toHaveCount(0);
});

test('a live org explains replay-only capture and shows the server’s 50 address limit', async ({
  page,
  problems,
}) => {
  await signIn(page, LIVE_ADMIN);
  const base = '/o/synthetic-live/admin/evaluation/';
  await page.goto(appUrl(base + 'outbox'));
  await expect(page.locator('main')).toContainText(
    'Only replays are captured.',
  );
  await page.goto(appUrl(base + 'allowlist'));
  await expect(page.locator('main')).toContainText(
    'This org is live; the allowlist has no effect.',
  );
  await expect(page.locator('main li')).toHaveCount(50);
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 409 /,
  );
  await page.getByLabel('Email address').fill('extra@cantori.example');
  await button(page, 'Add address').click();
  await expect(page.getByRole('alert')).toContainText(
    'The allowlist is full (50 addresses)',
  );
  await expect(page.locator('main li')).toHaveCount(50);
});

test('a past report replay links to all captured IDs and handles a day with no rehearsal', async ({
  page,
}) => {
  await signIn(page);
  const api = await apiPath(page);
  const schedules = api + 'report-schedules';
  const name = 'Before rehearsal';
  const list = z
    .object({ items: z.array(named) })
    .parse(await (await page.request.get(schedules)).json());
  const schedule =
    list.items.find((item) => item.name === name) ??
    row.parse(
      await post(page, schedules, {
        name,
        kind: 'pre_rehearsal',
        cadence: { weekdays: [2], time: '18:00' },
        active: false,
        recipients: [
          {
            kind: 'audience',
            expression: {
              version: 1,
              root: { kind: 'hasRole', role: 'org_admin' },
            },
          },
        ],
      }),
    );
  await page.goto(appUrl(outbox));
  const open = button(page, 'Replay a run');
  const dialog = page.getByRole('dialog');
  await travel(page);
  const history = page.waitForResponse('**/report-schedules');
  await open.click();
  expect((await history).request().headers()['tactus-as-of']).toBe(asOf);
  await expect(dialog).toContainText(
    'Replay uses current settings. Deleted schedules can’t run.',
  );
  await expect(
    dialog.getByRole('combobox', { name: 'Target' }),
  ).toHaveAccessibleDescription(
    /exit time travel, reopen Replay a run and set the date and time there/,
  );
  await expect(dialog.getByRole('combobox', { name: 'Target' })).toContainText(
    'No targets available',
  );
  await expectAccessible(page, 'evaluation-replay-history');
  await button(page, 'Exit time travel').click();
  await expect(dialog).toHaveCount(0);
  await expect(button(page, 'As of…')).toBeVisible();
  await open.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(button(page, 'Exit time travel')).toHaveCount(0);
  for (const key of ['Shift+Tab', ...Array<string>(14).fill('Tab')]) {
    await page.keyboard.press(key);
    expect(
      await dialog.evaluate((node) => node.contains(document.activeElement)),
    ).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.click();
  const target = dialog.getByRole('combobox', { name: 'Target' });
  await target.selectOption({ label: name + ' (inactive)' });
  await past(page);
  await expectAccessible(page, 'evaluation-replay');
  const replay = page.waitForResponse('**/replays');
  await button(page, 'Replay').click();
  const response = await replay;
  expect(response.request().postDataJSON()).toEqual({
    target: { kind: 'report_schedule', id: schedule.id },
    asOf,
  });
  const result = z
    .object({ capturedMailIds: z.array(z.uuid()).min(1) })
    .parse(await response.json());
  await expect(dialog).toContainText('1 message captured');
  await dialog.getByRole('link', { name: 'Show them' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(
    new RegExp('originId=' + schedule.id + '&reason=replay'),
  );
  for (const id of result.capturedMailIds) {
    await expect(
      page.locator('tbody a[href="' + outbox + '/' + id + '"]'),
    ).toBeVisible();
  }
  await expect(
    page.locator('tbody tr').filter({ hasNotText: replayTime }),
  ).toHaveCount(0);
  await expect(page.locator('tbody')).not.toContainText('Synthetic report');
  await open.click();
  await target.selectOption(schedule.id);
  await past(page);
  await dialog.locator('input[type=date]').fill('2026-11-02');
  await button(page, 'Replay').click();
  await expect(dialog).toContainText('Nothing would have been sent.');
  await expect(dialog.getByRole('link')).toHaveCount(0);
});

test('event replay uses the displayed DST occurrence and reloads events when a future minute becomes valid', async ({
  page,
}) => {
  await signIn(page);
  // The second 1:30 AM in New York.
  await page.clock.setFixedTime('2026-11-01T06:30:45Z');
  await page.goto(appUrl(outbox));
  let posts = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/replays')) posts++;
  });
  await button(page, 'Replay a run').click();
  const dialog = page.getByRole('dialog');
  const date = dialog.locator('input[type=date]');
  const time = dialog.locator('input[type=time]');
  await expect(time).toHaveValue('01:30');
  await expect(dialog).toContainText('Nov 1, 2026, 6:30 AM UTC');
  await dialog
    .getByRole('combobox', { name: 'Kind' })
    .selectOption('reminder_rule');
  const first = page.waitForRequest('**/events?*');
  await dialog
    .getByRole('combobox', { name: 'Target' })
    .selectOption({ label: 'Rehearsal reminder' });
  expect(new URL((await first).url()).searchParams.get('from')).toBe(
    '2026-04-15T06:30:00Z',
  );
  const event = dialog.getByRole('combobox', { name: 'Event' });
  await date.fill('2025-11-01');
  await time.fill('02:00');
  await event.selectOption({ index: 1 });
  const previous = await event.inputValue();
  await expect(button(page, 'Replay')).toBeEnabled();

  await page.clock.setFixedTime('2026-11-01T06:59:00Z');
  await date.fill('2026-11-01');
  await expect(event).toBeDisabled();
  await expect(event).toHaveValue('');
  const load = button(page, 'Load events');
  await load.click();
  await expect(dialog).toContainText('future');
  await page.clock.setFixedTime('2026-11-01T07:00:00Z');
  const refreshed = page.waitForRequest('**/events?*');
  await load.click();
  const range = new URL((await refreshed).url()).searchParams;
  expect(range.get('from')).toBe('2026-04-15T07:00:00Z');
  expect(range.get('to')).toBe('2027-05-20T07:00:00Z');
  await expect(event).toBeEnabled();
  await expect(event.locator('option[value="' + previous + '"]')).toHaveCount(
    0,
  );
  await expect(event).toHaveValue('');
  await expect(button(page, 'Replay')).toBeDisabled();
  expect(posts).toBe(0);

  await event.selectOption({
    label: 'Overnight rehearsal · Nov 1, 2026, 1:30 AM',
  });
  const id = await event.inputValue();
  const replay = page.waitForResponse('**/replays');
  await button(page, 'Replay').click();
  const response = await replay;
  expect(response.status()).toBe(200);
  expect(posts).toBe(1);
  expect(response.request().postDataJSON()).toMatchObject({
    asOf: '2026-11-01T07:00:00Z',
    target: { subject: { type: 'event', id } },
  });
});

test('time-travel replay requires the right subject and only the command omits the as-of header', async ({
  page,
  problems,
}) => {
  await signIn(page);
  await page.goto(appUrl(outbox));
  await travel(page);
  const sent: { path: string; header: string | undefined }[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/v1/orgs/'))
      sent.push({ path: pathname, header: request.headers()['tactus-as-of'] });
  });
  await button(page, 'Replay a run').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('input[type=date]')).toHaveValue('2026-11-01');
  await expect(dialog.locator('input[type=time]')).toHaveValue('00:30');
  await expect(button(page, 'Exit time travel')).toBeVisible();
  await dialog
    .getByRole('combobox', { name: 'Kind' })
    .selectOption('reminder_rule');
  await expect(button(page, 'Exit time travel')).toHaveCount(0);
  const target = dialog.getByRole('combobox', { name: 'Target' });
  await target.selectOption({ label: 'Weekly update (inactive)' });
  await expect(dialog.getByRole('combobox')).toHaveCount(2);
  await target.selectOption({ label: 'Production kickoff (inactive)' });
  const production = dialog.getByRole('combobox', { name: 'Production' });
  await production.selectOption({
    label: 'Oct 1, 2026 · 2026-27 Concert 1',
  });
  await expectAccessible(page, 'evaluation-replay-production');
  await target.selectOption({ label: 'Rehearsal reminder' });
  const event = dialog.getByRole('combobox', { name: 'Event' });
  await expect(event).toBeEnabled();
  await expect(event).toContainText(
    'Choir weekend · Nov 7, 2026 – Nov 8, 2026 · All day',
  );
  const submit = button(page, 'Replay');
  await expect(submit).toBeDisabled();
  const option = event
    .locator('option')
    .filter({ hasText: 'Overnight rehearsal' });
  await expect(option).toHaveCount(1);
  await event.selectOption({
    index: await option.evaluate((node) => (node as HTMLOptionElement).index),
  });
  const chosen = await event.inputValue();
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 422 /,
  );
  await page.route(
    '**/replays',
    async (route) => {
      const body = z
        .object({ asOf: z.string(), target: row.extend({ kind: z.string() }) })
        .parse(route.request().postDataJSON());
      await route.continue({ postData: JSON.stringify(body) });
    },
    { times: 1 },
  );
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText(
    'Choose an event or a production for this reminder.',
  );
  const replay = page.waitForResponse('**/replays');
  await submit.click();
  const response = await replay;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({
    asOf,
    target: { kind: 'reminder_rule', subject: { type: 'event', id: chosen } },
  });
  expect(await response.json()).toMatchObject({
    recipientCount: 2,
    suppressed: { leave: 1, cap: 0 },
  });
  await expect(dialog).toContainText('2 messages captured');
  await expect(dialog).toContainText('1 recipient was on leave.');
  await dialog.getByRole('link', { name: 'Show them' }).click();
  await expect(page.locator('tbody tr').first()).toContainText(replayTime);
  expect(
    sent
      .filter((req) => req.path.endsWith('/replays'))
      .map((req) => req.header),
  ).toEqual([undefined, undefined]);
  const others = sent.filter((req) => !req.path.endsWith('/replays'));
  for (const path of [
    'reminder-rules',
    'events',
    'productions',
    'captured-mail',
  ])
    expect(others.some((req) => req.path.endsWith('/' + path))).toBe(true);
  expect(others.every((req) => req.header === asOf)).toBe(true);
});

test('revoking login access hides the allowlist after a removal returns 404', async ({
  page,
  problems,
}) => {
  await signIn(page);
  const path = appUrl('/api/v1/orgs/' + ORG_A + '/mail-allowlist');
  const entry = row.parse(await post(page, path, { address }));
  const removal = path + '/' + entry.id;
  try {
    await page.goto(appUrl('/o/synthetic-alpha/admin/evaluation/allowlist'));
    await expect(page.locator('main')).toContainText(address);
    await button(page, 'Remove').click();
    await setLoginRole('alpha', 'member');
    problems.expected.push(
      /^Failed to load resource: the server responded with a status of 404 /,
    );
    const refused = page.waitForResponse(removal);
    const recheck = page.waitForResponse('**/api/v1/orgs/*/me');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Remove' })
      .click();
    expect((await refused).status()).toBe(404);
    expect((await recheck).status()).toBe(404);
    await expect(page.locator('h1')).toHaveText(
      "We couldn't find that organization",
    );
    await expect(page.locator('body')).not.toContainText(address);
    await expect(
      page.locator('main button, main input, dialog, nav'),
    ).toHaveCount(0);
  } finally {
    await setLoginRole('alpha', null);
    const removed = await page.request.delete(removal, {
      headers: { Origin: new URL(appUrl()).origin },
    });
    expect(removed.status()).toBe(204);
  }
});

test('a missing replay target still shows its error in the dialog after membership is confirmed', async ({
  page,
  problems,
}) => {
  await signIn(page);
  await page.goto(appUrl(outbox));
  await chooseWeeklyReplay(page);
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 404 /,
  );
  await page.route('**/replays', (route) =>
    route.continue({
      postData: JSON.stringify({
        target: {
          kind: 'reminder_rule',
          id: '01920000-0000-7000-8000-000000000136',
        },
        asOf,
      }),
    }),
  );
  const recheck = page.waitForResponse('**/api/v1/orgs/*/me');
  await button(page, 'Replay').click();
  expect((await recheck).status()).toBe(200);
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText(
    'We couldn’t find that.',
  );
  await expect(button(page, 'Replay')).toBeEnabled();
});

for (const action of ['add address', 'replay']) {
  test(
    'revoking admin access during submission hides data and controls for ' +
      action,
    async ({ page, problems }) => {
      await signIn(page);
      const replay = action === 'replay';
      await page.goto(appUrl(replay ? outbox : allowlist));
      const main = page.locator('main');
      const personal = replay ? 'Synthetic report' : 'op@example.test';
      await expect(main).toContainText(personal);
      if (replay) await chooseWeeklyReplay(page);
      else await page.getByLabel('Email address').fill(address);
      await setCapabilities(page, []);
      await denyAccess(
        page,
        problems,
        replay ? '**/replays' : '**/mail-allowlist',
      );
      const recheck = page.waitForResponse('**/api/v1/orgs/*/me');
      await button(page, replay ? 'Replay' : 'Add address').click();
      expect((await recheck).status()).toBe(200);
      await expect(page.locator('h1')).toHaveText(
        "You don't have access to this page",
      );
      await expect(main).not.toContainText(personal);
      await expect(main.locator('button, input, dialog')).toHaveCount(0);
      await expect(
        page.locator('nav a[href*="/admin/evaluation/"]'),
      ).toHaveCount(0);
    },
  );
}

test('members cannot navigate to or read evaluation data or replay a run', async ({
  page,
}) => {
  await signIn(page, MEMBER);
  const id = '01920000-0000-7000-8000-000000000136';
  for (const path of ['outbox', 'outbox/' + id, 'allowlist']) {
    await page.goto(appUrl('/o/synthetic-alpha/admin/evaluation/' + path));
    await expect(page.locator('h1')).toHaveText(
      "You don't have access to this page",
    );
    await expect(page.locator('nav a[href*="/admin/evaluation/"]')).toHaveCount(
      0,
    );
    await expect(button(page, 'Replay a run')).toHaveCount(0);
  }
  const org = appUrl('/api/v1/orgs/' + ORG_A + '/');
  for (const path of ['captured-mail', 'captured-mail/' + id, 'mail-allowlist'])
    expect((await page.request.get(org + path)).status()).toBe(403);
  for (const [path, data] of [
    ['mail-allowlist', { address }],
    ['replays', { asOf, target: { kind: 'report_schedule', id } }],
  ] as const) {
    expect(
      (
        await page.request.post(org + path, {
          data,
          headers: { Origin: new URL(appUrl()).origin },
        })
      ).status(),
    ).toBe(403);
  }
});

test('all evaluation screens and the open replay dialog localize and reflow', async ({
  page,
}) => {
  await signIn(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(pseudoUrl(outbox));
  const report = page.getByRole('link', {
    name: 'Synthetic report',
    exact: true,
  });
  await expect(report).toBeVisible();
  await expectNoUnlocalizedText(page);
  await expectNoHorizontalScroll(page);
  await page.locator('main button[aria-haspopup=dialog]').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectNoUnlocalizedText(page);
  await expectNoHorizontalScroll(page);
  await page.keyboard.press('Escape');
  await report.click();
  await page.locator('summary').click();
  await expectNoUnlocalizedText(page);
  await expectNoHorizontalScroll(page);
  await page.goto(pseudoUrl(allowlist));
  await expect(page.locator('main li').first()).toBeVisible();
  await expectNoUnlocalizedText(page);
  await expectNoHorizontalScroll(page);
});
