import type { Locator, Page, Route } from '@playwright/test';
import type { components } from '@tactus/api-client';
import { ATTENDANCE_POLICY_PRESETS } from '@tactus/domain/attendance-policy-settings';
import {
  ORG_A,
  ORG_A_EVENTS,
  POLICY_ENSEMBLE,
  POLICY_EVENTS,
  POLICY_PRODUCTIONS,
} from '@tactus/test-db/fixtures';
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
  setCapabilities,
  test,
} from './fixtures.ts';
import { MEMBER, reportCanaries } from './seed.ts';
import { signIn } from './signin.ts';

type Debrief = components['schemas']['RehearsalDebrief'];
type Dashboard = components['schemas']['PreRehearsalDashboard'];
type Pipeline = components['schemas']['PipelineView'];
const org = '/o/synthetic-alpha';
const debrief = org + '/reports/debrief';
const dashboard = org + '/reports/pre-rehearsal';
const pipeline = org + '/reports/pipeline';
const policy = org + '/settings/attendance-policy';
const selected = debrief + '?event=' + POLICY_EVENTS.marked.r2;
const upcoming = dashboard + '?event=' + ORG_A_EVENTS.winter.rehearsal2;
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
const section = (page: Page, name: string) =>
  page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
const snapshot = '2026-10-31T12:34:56.123456Z';

test.use({ timezoneId: 'UTC' });

async function asOf(page: Page) {
  await page.evaluate((id) => {
    sessionStorage.setItem(
      'tactus.asOf.' + id,
      '2026-10-31 12:34:56.123456+00',
    );
  }, ORG_A);
}

async function compareSection(
  table: Locator,
  index: number,
  label: string,
  counts: number[],
) {
  const row =
    index === -1
      ? table.locator('tfoot tr')
      : table.locator('tbody tr').nth(index);
  await expect(row.locator('th')).toHaveText(label);
  await expect(row.locator('td > span:last-child')).toHaveText(
    counts.map(String),
  );
}
async function check(page: Page, name: string) {
  await expectNoHorizontalScroll(page);
  for (const canary of reportCanaries)
    await expect(page.locator('main')).not.toContainText(canary);
  await expectAccessible(page, name);
}

test('debrief follows event, section and policy data, renders guidance as text and requests risk overrides', async ({
  page,
}) => {
  await signIn(page);
  const result = page.waitForResponse('**/reports/rehearsal-debrief?*');
  await page.goto(appUrl(selected));
  const data = (await (await result).json()) as Debrief;
  const main = page.locator('main');
  await expect(main.locator('time')).toContainText('Oct 15, 2026, 7:00 PM');
  await expect(main.locator('time')).toContainText('America/New_York');
  const table = page.getByRole('table', { name: 'Attendance by section' });
  const cells = (counts: Record<string, number>) =>
    data.tonight.columns.map((c) => counts[c.key] ?? 0);
  for (const [index, row] of data.tonight.rows.entries()) {
    const group = data.sections.find((s) => s.sectionId === row.sectionId);
    if (!group) throw new Error('Section missing from response');
    await compareSection(table, index, group.name, cells(row.counts));
    if (group.color)
      await expect(
        table.locator('tbody tr').nth(index).locator('circle'),
      ).toHaveAttribute('fill', group.color);
  }
  await compareSection(table, -1, 'Total', cells(data.tonight.totals));
  const absences = section(page, 'Absences');
  await expect(absences).toContainText('AWOL');
  await expect(absences).toContainText('Marked');
  await expect(absences).toContainText('Unmarked');
  await expect(absences).toContainText('2nd absence');
  for (const person of data.absences) {
    await expect(
      absences.locator('li').filter({ hasText: person.displayName }),
    ).toContainText(person.kind === 'awol' ? 'AWOL' : 'Marked');
  }
  for (const step of data.guidance)
    await expect(section(page, 'Policy guidance')).toContainText(step.guidance);
  await expect(section(page, 'Flagged attendance')).toContainText('Late');
  await expect(section(page, 'Flagged attendance')).toContainText(
    'Synthetic Soprano 1',
  );
  await check(page, 'debrief');

  const literal = '<script>throw new Error()</script> <em>text</em>';
  await page.route(
    '**/reports/rehearsal-debrief?*',
    async (route) => {
      const response = await route.fetch();
      const original = (await response.json()) as Debrief;
      await route.fulfill({
        response,
        json: {
          ...original,
          guidance: original.guidance.map((step) => ({
            ...step,
            guidance: literal,
          })),
        },
      });
    },
    { times: 1 },
  );
  await page.reload();
  await expect(section(page, 'Policy guidance')).toContainText(literal);
  await expect(main.locator('script,em')).toHaveCount(0);

  await asOf(page);
  await page.reload();
  const before = page.waitForResponse((response) =>
    response
      .url()
      .includes('reports/rehearsal-debrief?eventId=' + POLICY_EVENTS.atRisk.r4),
  );
  await page
    .getByRole('combobox', { name: 'Event' })
    .selectOption(POLICY_EVENTS.atRisk.r4);
  const first = await before;
  expect(first.request().headers()['tactus-as-of']).toBe(snapshot);
  const initial = (await first.json()) as Debrief;
  expect(initial.absences[0]?.step).toMatchObject({
    position: 3,
    isHighest: false,
  });
  const list = main.locator('[aria-live=polite] li');
  await expect(list).toHaveCount(initial.production.atRisk.length);
  await expect(main).toContainText('Synthetic Tenor 4');
  await expect(main).not.toContainText('Highest step');
  await page.getByLabel('At-risk threshold').fill('3.5');
  await page.getByLabel('Count projected absences').uncheck();
  const after = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname.endsWith('/reports/rehearsal-debrief') &&
      url.searchParams.get('atRiskThreshold') === '3.5' &&
      url.searchParams.get('countProjected') === 'false'
    );
  });
  await button(page, 'Apply to this report').click();
  const updated = (await (await after).json()) as Debrief;
  expect(updated.production.atRisk.length).toBeLessThan(
    initial.production.atRisk.length,
  );
  await expect(list).toHaveCount(updated.production.atRisk.length);
  for (const person of updated.production.atRisk)
    await expect(main.locator('[aria-live=polite]')).toContainText(
      person.displayName,
    );
  await expect(main.locator('[aria-live=polite]')).not.toContainText(
    'Synthetic Tenor 4',
  );
});

test('the highest configured step has a visible label in absences, guidance and risk', async ({
  page,
}) => {
  await signIn(page);
  await asOf(page);
  await page.route('**/reports/rehearsal-debrief?*', async (route) => {
    const response = await route.fetch();
    const report = (await response.json()) as Debrief;
    // Model a three-step ladder without editing the shared policy.
    for (const { step } of [...report.absences, ...report.production.atRisk]) {
      if (step?.position === 3) step.isHighest = true;
    }
    for (const step of report.guidance) {
      if (step.position === 3) step.isHighest = true;
    }
    await route.fulfill({ response, json: report });
  });
  await page.goto(appUrl(debrief + '?event=' + POLICY_EVENTS.atRisk.r4));
  const highest = 'Highest step (3)';
  await expect(section(page, 'Absences')).toContainText(highest);
  await expect(section(page, 'Policy guidance')).toContainText(highest);
  const risk = page.locator('main [aria-live=polite] li');
  await expect(risk.filter({ hasText: 'Synthetic Tenor 1' })).toContainText(
    highest,
  );
  await expect(risk.filter({ hasText: 'Synthetic Tenor 3' })).toContainText(
    'Step 2',
  );
  await check(page, 'debrief-highest-step');
});

test('apply and reset discard risk drafts even when the report settings stay the same', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(selected));
  const threshold = page.getByLabel('At-risk threshold');
  const projected = page.getByLabel('Count projected absences');
  const apply = button(page, 'Apply to this report');
  const reset = button(page, 'Use policy settings');
  async function expectPolicy() {
    await expect(threshold).toHaveValue('3');
    await expect(projected).toBeChecked();
    await expect(threshold).toHaveAttribute('aria-invalid', 'false');
    await expect(page.locator('#threshold-error')).toHaveCount(0);
  }
  await expectPolicy();

  // Omitting the threshold leaves the effective policy at 3, including projections.
  await threshold.clear();
  const applied = page.waitForResponse('**/reports/rehearsal-debrief?*');
  await apply.click();
  const response = await applied;
  expect(new URL(response.url()).searchParams.has('atRiskThreshold')).toBe(
    false,
  );
  expect(await response.json()).toMatchObject({
    production: { atRiskThreshold: '3', atRiskCountsProjected: true },
  });
  await expect(reset).toBeEnabled();
  await expectPolicy();

  await threshold.fill('9');
  await projected.uncheck();
  await reset.click();
  await expect(reset).toHaveCount(0);
  await expectPolicy();

  await apply.click();
  await expect(reset).toBeEnabled();
  await threshold.fill('0');
  await apply.click();
  await expect(threshold).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#threshold-error')).toBeVisible();
  await reset.click();
  await expect(reset).toHaveCount(0);
  await expectPolicy();
});

test('a second focus replaces a pending debrief after a manager loses only the selected production', async ({
  page,
  problems,
}) => {
  await signIn(page);
  const me = '**/api/v1/orgs/*/me';
  await page.route(me, async (route) => {
    const response = await route.fetch();
    const membership =
      (await response.json()) as components['schemas']['OrgMembership'];
    await route.fulfill({
      response,
      json: { ...membership, capabilities: [], productionAttendance: true },
    });
  });
  await page.goto(appUrl(selected));
  await expect(section(page, 'Flagged attendance')).toContainText(
    'Synthetic Soprano 1',
  );
  const detail = '**/api/v1/orgs/*/reports/rehearsal-debrief?*';
  const release = await holdReplies(page, [detail]);
  try {
    // Another production remains available under the same membership.
    await page.route('**/reports/attendance-events?*', async (route) => {
      const response = await route.fetch();
      const choices =
        (await response.json()) as components['schemas']['AttendanceReportEventsPage'];
      await route.fulfill({
        response,
        json: {
          ...choices,
          items: choices.items.filter(
            (item) => item.id === POLICY_EVENTS.atRisk.r4,
          ),
        },
      });
    });
    await denyAccess(page, problems, detail);
    const membership = page.waitForResponse(me);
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
  await expect(page.locator('main')).not.toContainText('Synthetic Soprano 1');
});

test('pre-rehearsal shows the API status counts, names and section colors', async ({
  page,
}) => {
  await signIn(page);
  await asOf(page);
  const result = page.waitForResponse(
    '**/api/v1/orgs/*/reports/pre-rehearsal?*',
  );
  await page.goto(appUrl(upcoming));
  const response = await result;
  expect(response.request().headers()['tactus-as-of']).toBe(snapshot);
  const data = (await response.json()) as Dashboard;
  const table = page.getByRole('table', { name: 'Expected by section' });
  const counts = (c: Dashboard['totals']) => [
    c.confirmed,
    c.maybe,
    c.absent,
    c.excused,
    c.not_marked,
  ];
  for (const [index, row] of data.rows.entries()) {
    const group = data.sections.find((s) => s.sectionId === row.sectionId);
    if (!group) throw new Error('Section missing from response');
    await compareSection(table, index, group.name, counts(row.counts));
  }
  await compareSection(table, -1, 'Total', counts(data.totals));
  for (const people of Object.values(data.lists))
    for (const person of people)
      await expect(section(page, 'Responses to review')).toContainText(
        person.displayName,
      );
  await expect(section(page, 'Responses to review')).toContainText(
    'Tenor Synthetic',
  );
  await check(page, 'pre-rehearsal');
});

test('pipeline installs and orders the live sections and becomes read-only in the past', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(pipeline));
  await expect(button(page, 'Install presets')).toBeEnabled();
  // Keep the API reachable while the OS reports offline, including during
  // the reads that replace the initial list and confirm each reorder.
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  const installed = page.waitForResponse('**/reports/pipeline/presets');
  await button(page, 'Install presets').click();
  const view = (await (await installed).json()) as Pipeline;
  const groups = page.locator('main ol > li');
  await expect(groups).toHaveCount(5);
  for (const [index, item] of view.sections.entries()) {
    const group = groups.nth(index);
    await expect(group.locator('h2 bdi')).toHaveText(item.name);
    await expect(group).toContainText(
      item.emphasis === 'action' ? 'Action needed' : 'For information',
    );
    await expect(group.locator('ul > li')).toHaveCount(item.members.length);
    for (const person of item.members)
      await expect(group).toContainText(person.displayName);
  }
  await check(page, 'pipeline');
  const first = view.sections[0];
  if (!first) throw new Error('Expected presets');
  const moved = page.waitForResponse('**/reports/pipeline/sections');
  await button(page, 'Move down · ' + first.name).click();
  expect((await moved).status()).toBe(200);
  await expect(groups.nth(1).locator('h2 bdi')).toHaveText(first.name);
  await button(page, 'Move up · ' + first.name).click();
  await expect(groups.first().locator('h2 bdi')).toHaveText(first.name);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await asOf(page);
  const historical = page.waitForResponse('**/api/v1/orgs/*/reports/pipeline');
  await page.reload();
  expect((await historical).request().headers()['tactus-as-of']).toBe(snapshot);
  await expect(button(page, 'Install presets')).toBeDisabled();
  await expect(button(page, 'Move down · ' + first.name)).toBeDisabled();
});

test('invalid pipeline groups explain how to repair the section list without resetting it or queueing writes', async ({
  page,
  problems,
}) => {
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of (422|409) /,
  );
  await signIn(page);
  const read = '**/api/v1/orgs/*/reports/pipeline';
  const writes: string[] = [];
  async function reject(route: Route) {
    const method = route.request().method();
    if (method !== 'GET') writes.push(method);
    const status = method === 'PUT' ? 422 : 409;
    await route.fulfill({
      status,
      contentType: 'application/problem+json',
      json: {
        type: 'https://jointactus.com/problems/command-rejected',
        title: 'Command rejected',
        status,
        instance: 'urn:uuid:01920000-0000-7000-8000-000000001370',
        code: 'invalid_audience',
      },
    });
  }
  const view: Pipeline = {
    asOf: snapshot,
    current: null,
    next: null,
    sections: [
      '01920000-0000-7000-8000-000000001371',
      '01920000-0000-7000-8000-000000001372',
    ].map((groupId, index) => ({
      groupId,
      name: 'Synthetic group ' + String(index + 1),
      emphasis: 'info',
      presetKey: null,
      members: [],
    })),
  };
  await page.route(read, (route) => route.fulfill({ json: view }));
  await page.route(read + '/presets', reject);
  await page.route(read + '/sections', reject);
  const alert = page.locator('main').getByRole('alert');
  const remedy = 'PUT /api/v1/orgs/{orgId}/reports/pipeline/sections';
  for (const action of ['Install presets', 'Move down · Synthetic group 1']) {
    await page.goto(appUrl(pipeline));
    await expect(button(page, action)).toBeEnabled();
    // Report offline to TanStack while leaving the fixture API reachable.
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await button(page, action).click();
    await expect(alert).toContainText(remedy);
    await expect(alert).toContainText(
      'replace the section list with valid groups',
    );
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
  }
  await page.route(read, reject);
  await page.goto(appUrl(pipeline));
  await expect(alert).toContainText(remedy);
  await expect(button(page, 'Install presets')).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await page.goto(pseudoUrl(pipeline));
  await expect(alert).toBeVisible();
  await expectNoUnlocalizedText(page);
  await setCapabilities(page, ['rosters:read', 'auditions:read']);
  await page.goto(appUrl(pipeline));
  await expect(alert).toContainText('Ask an administrator');
  expect(writes).toEqual(['POST', 'PUT']);
});

test('advanced attendance conditions are optional, keyboard accessible and temporary', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(policy));
  await page.getByLabel('Ensemble').selectOption(POLICY_ENSEMBLE);
  const impact = page.getByRole('region', { name: 'Threshold impact' });
  const event = impact.getByRole('combobox', { name: 'Event' });
  await event.selectOption(POLICY_EVENTS.lateFree.r3);
  const writes: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'GET' && req.url().endsWith('/attendance-policy'))
      writes.push(req.method());
  });
  const rules = impact.locator('details');
  await rules.locator('summary').press('Enter');
  await rules.getByLabel('Compare with step').selectOption('4');
  const kind = rules.getByRole('combobox', { name: 'Condition', exact: true });
  await kind.first().selectOption('and');
  await button(page, 'Add condition').click();
  await kind.nth(2).selectOption('not');
  await kind.nth(3).selectOption('rate');
  const percentage = rules.getByLabel('Percentage (0–100)');
  await percentage.fill('101');
  await expect(rules.getByRole('alert')).toBeVisible();
  await expect(rules.getByText('Test rule')).toHaveCount(0);
  await rules.getByLabel('Comparison').last().selectOption('gte');
  await percentage.fill('75');
  await percentage.press('Enter');
  await button(page, 'Test rule').press('Enter');
  await expect(rules.getByText('Synthetic Alto 1')).toBeVisible();
  // Both November events have ended in the browser fixture. Their two
  // missing marks count alongside the two October absences.
  await expect(rules.getByText('Comparison 1 · Met · 4')).toBeVisible();
  await expect(
    rules.getByText('Comparison 2 · Not met · 0.5 / 5', { exact: true }),
  ).toBeVisible();
  await check(page, 'attendance-rule');
  await percentage.fill('50');
  await expect(rules.getByText('Synthetic Alto 1')).toHaveCount(0);
  await rules.getByRole('button', { name: 'Remove condition 1.2' }).click();
  await expect(percentage).toHaveCount(0);
  await event.selectOption(POLICY_EVENTS.retreat.retreat);
  await expect(rules.getByLabel('Compare with step')).toHaveValue('1');
  expect(writes).toEqual([]);
});

test('threshold impact stays in one ensemble and leaves the draft unsaved', async ({
  page,
  problems,
}) => {
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 422 /,
  );
  await signIn(page);
  await page.goto(appUrl(policy));
  await page.getByLabel('Ensemble').selectOption(POLICY_ENSEMBLE);
  const impact = page.getByRole('region', { name: 'Threshold impact' });
  const event = impact.getByRole('combobox', { name: 'Event' });
  await event.selectOption(POLICY_EVENTS.retreat.retreat);
  await expect(
    event.locator('option[value="' + ORG_A_EVENTS.spring.rehearsal1 + '"]'),
  ).toHaveCount(0);
  const writes: string[] = [];
  page.on('request', (request) => {
    if (
      request.url().endsWith('/attendance-policy') &&
      request.method() !== 'GET'
    )
      writes.push(request.method());
  });
  const inputs = page.getByLabel('Absence points', { exact: true });
  const preview = button(page, 'Preview changes');
  await inputs.nth(1).fill('1');
  await preview.click();
  await expect(impact.getByRole('alert')).toContainText('more absence points');
  await inputs.nth(0).fill('0.25');
  await inputs.nth(1).fill('1.5');
  await inputs.nth(2).fill('2');
  await expect(impact.getByRole('alert')).toHaveCount(0);
  await preview.press('Enter');
  await expect(impact.getByText('Synthetic Bass 1')).toHaveCount(2);
  await expect(impact.getByText('Entering · 1')).toHaveCount(2);
  await expect(impact.getByText('Leaving · 0')).toHaveCount(4);
  await check(page, 'threshold-impact');
  await inputs.nth(0).fill('6');
  await expect(impact.getByText('Synthetic Bass 1')).toHaveCount(0);
  await inputs.nth(1).fill('7');
  await inputs.nth(2).fill('8');
  await inputs.nth(3).fill('9');
  await preview.click();
  await expect(impact.getByText('Leaving · 1')).toHaveCount(1);
  await event.selectOption(POLICY_EVENTS.marked.r2);
  await expect(impact.getByText('Leaving · 1')).toHaveCount(0);
  await page.getByLabel('Count points over').selectOption('season');
  await expect(preview).toHaveCount(0);
  await expect(impact).toContainText('Restore the saved scope');
  expect(writes).toEqual([]);
  await asOf(page);
  await page.reload();
  await expect(
    page.getByText(/Viewing Synthetic Alpha as of/).first(),
  ).toBeVisible();
  await expect(impact).toHaveCount(0);
});

test('recorded version comparison works during time travel with no policy write', async ({
  page,
}) => {
  await signIn(page);
  await asOf(page);
  await page.goto(appUrl(policy));
  await page.getByLabel('Ensemble').selectOption(POLICY_ENSEMBLE);
  await expect(button(page, 'Save policy')).toBeDisabled();
  const requests: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() !== 'GET' &&
      request.url().includes('/attendance-policy')
    )
      requests.push(new URL(request.url()).pathname);
  });
  const history = page
    .locator('details')
    .filter({ hasText: 'Version history' });
  await history.locator('summary').press('Enter');
  const panel = page.getByRole('region', {
    name: 'Compare a recorded version',
  });
  const pick = panel.getByLabel('Alternative version');
  const choose = button(page, 'Compare version');
  await expect(choose).toHaveCount(0);
  await expect(pick.locator('option')).toHaveCount(3);
  await pick.selectOption({ label: 'Version 2 · Synthetic season policy' });
  const event = panel.getByRole('combobox', { name: 'Event' });
  await event.selectOption(POLICY_EVENTS.lateFree.r3);
  expect(requests).toEqual([]);
  const response = page.waitForResponse('**/attendance-policy/version-preview');
  await choose.press('Enter');
  const result = await response;
  expect(result.status()).toBe(200);
  expect(result.request().headers()['tactus-as-of']).toBe(snapshot);
  expect(result.request().postDataJSON()).toEqual({
    versionId: await pick.inputValue(),
    expectedScope: {
      ensembleId: POLICY_ENSEMBLE,
      scope: 'production',
      windowDays: null,
    },
  });
  await expect(panel.getByText('One production → One season')).toBeVisible();
  await expect(panel.getByText('Synthetic Tenor 1')).toHaveCount(3);
  await expect(panel.getByText('Synthetic Alto 1')).toHaveCount(0);
  await check(page, 'policy-comparison');
  await event.selectOption(POLICY_EVENTS.retreat.retreat);
  await expect(panel.getByText(/Compared on/)).toHaveCount(0);
  await choose.click();
  await expect(panel.getByText(/Compared on/)).toBeVisible();
  await pick.selectOption({
    label: 'Version 1 · ' + ATTENDANCE_POLICY_PRESETS.cantori.name,
  });
  await expect(panel.getByText(/Compared on/)).toHaveCount(0);
  expect(requests).toEqual(
    [POLICY_EVENTS.lateFree.r3, POLICY_EVENTS.retreat.retreat].map(
      (id) =>
        '/api/v1/orgs/' +
        ORG_A +
        '/events/' +
        id +
        '/attendance-policy/version-preview',
    ),
  );
});

test('policy adoption distinguishes repeated gig names by dates and ID in the checkbox label', async ({
  page,
}) => {
  await signIn(page);
  await page.route('**/orgs/*/productions', async (route) => {
    const response = await route.fetch();
    const choices =
      (await response.json()) as components['schemas']['ProductionsPage'];
    await route.fulfill({
      response,
      json: {
        ...choices,
        items: choices.items.map((item) => {
          if (item.ensembleId !== POLICY_ENSEMBLE) return item;
          const undated =
            item.id === POLICY_PRODUCTIONS.marked ||
            item.id === POLICY_PRODUCTIONS.atRisk;
          return {
            ...item,
            name: 'Synthetic gig',
            span: undated
              ? null
              : { from: '2027-02-01T22:00:00Z', to: '2027-02-03T05:00:00Z' },
            eventCount: undated ? 0 : 2,
            anchorAt: null,
          };
        }),
      },
    });
  });
  await page.goto(appUrl(policy));
  await page.getByLabel('Ensemble').selectOption(POLICY_ENSEMBLE);
  await button(page, 'Change how this applies').click();
  const checkbox = (id: string, dates: string) =>
    page.getByRole('checkbox', {
      name: 'Synthetic gig ' + dates + ' Production ID ' + id,
      exact: true,
    });
  const noDates = 'No dates scheduled';
  const span = 'Feb 1, 2027 – Feb 2, 2027';
  const undated = checkbox(POLICY_PRODUCTIONS.marked, noDates);
  const dated = checkbox(POLICY_PRODUCTIONS.retreat, span);
  await undated.press('Space');
  await dated.press('Space');
  await expect(undated).toBeChecked();
  await expect(dated).toBeChecked();
  await expect(checkbox(POLICY_PRODUCTIONS.lateFree, span)).not.toBeChecked();
  await expect(checkbox(POLICY_PRODUCTIONS.atRisk, noDates)).not.toBeChecked();
  await check(page, 'policy-duplicate-names');
  const versions = '**/attendance-policy/versions';
  await page.route(versions, (route) =>
    route.fulfill({
      json: {
        changed: false,
        ladderId: '01920000-0000-7000-8000-000000001370',
      },
    }),
  );
  const sent = page.waitForRequest(versions);
  await button(page, 'Save policy').click();
  expect((await sent).postDataJSON()).toMatchObject({
    adoptProductionIds: [POLICY_PRODUCTIONS.marked, POLICY_PRODUCTIONS.retreat],
  });
});

test('both draft previews explain inherited periods and distinguish stale saved scope', async ({
  page,
  problems,
}) => {
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 409 /,
  );
  await signIn(page);
  await page.goto(appUrl(policy));
  await page.getByLabel('Ensemble').selectOption(POLICY_ENSEMBLE);
  let code = 'policy_period_mismatch';
  await page.route('**/attendance-policy/*-preview', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/problem+json',
      json: {
        type: 'https://jointactus.com/problems/command-rejected',
        title: 'Command rejected',
        status: 409,
        instance: 'urn:uuid:01920000-0000-7000-8000-000000001370',
        code,
      },
    }),
  );
  const impact = page.getByRole('region', { name: 'Threshold impact' });
  await impact.locator('details summary').press('Enter');
  const runBoth = async () => {
    await button(page, 'Preview changes').click();
    await button(page, 'Test rule').click();
  };
  await runBoth();
  await expect(
    impact.getByRole('alert').filter({ hasText: 'Open Version history' }),
  ).toHaveCount(2);
  await expect(impact.getByText(/Compared on/)).toHaveCount(0);
  code = 'policy_scope_changed';
  await runBoth();
  await expect(
    impact.getByRole('alert').filter({ hasText: 'Reload the policy' }),
  ).toHaveCount(2);
  await expect(
    impact.getByText('Open Version history', { exact: false }),
  ).toHaveCount(0);
});

test('policy adoption refuses a stale selection after a production closes', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(policy));
  await page.getByLabel('Ensemble').selectOption(POLICY_ENSEMBLE);
  await button(page, 'Change how this applies').click();
  const production = page.getByRole('checkbox', {
    name: 'Synthetic marked scenario',
  });
  await production.check();
  await page.getByLabel('Choose an effective date').check();
  const date = page.getByLabel('Effective date and time');
  await date.fill('2031-06-18T18:30');
  const save = button(page, 'Save policy');
  await expect(save).toBeEnabled();
  await page.route('**/orgs/*/productions', async (route) => {
    const response = await route.fetch();
    const choices =
      (await response.json()) as components['schemas']['ProductionsPage'];
    await route.fulfill({
      response,
      json: {
        ...choices,
        items: choices.items.map((item) =>
          item.id === POLICY_PRODUCTIONS.marked
            ? { ...item, state: 'completed' }
            : item,
        ),
      },
    });
  });
  await refocusWindow(page);
  await expect(page.getByRole('alert')).toContainText(
    'A production is no longer available',
  );
  await expect(production).toHaveCount(0);
  await expect(save).toBeDisabled();
  await page.getByLabel('Count points over').selectOption('season');
  await expect(date).toHaveValue('2031-06-18T18:30');
  await expect(save).toBeEnabled();
  await button(page, 'Reset to defaults').click();
  await expect(date).toHaveCount(0);
});

test('policy scheduling and adoption save only an explicit version and refresh the active editor', async ({
  page,
}) => {
  await signIn(page);
  await page.goto(appUrl(policy));
  await page.getByLabel('Ensemble').selectOption(POLICY_ENSEMBLE);
  const options = page.getByRole('region', { name: 'When changes apply' });
  const edit = button(page, 'Change how this applies');
  const save = button(page, 'Save policy');
  const history = page
    .locator('details')
    .filter({ hasText: 'Version history' });
  const date = page.getByLabel('Effective date and time');
  const selected = options.getByRole('checkbox', {
    name: 'Synthetic marked scenario',
  });
  const writes: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() !== 'GET' &&
      /\/attendance-policy(?:\/versions)?$/.test(request.url())
    )
      writes.push(request.method());
  });
  await edit.press('Enter');
  await expect(selected).not.toBeChecked();
  await expect(options.getByRole('group').getByRole('checkbox')).toHaveCount(4);
  await selected.press('Space');
  await page.getByLabel('Count points over').selectOption('season');
  await expect(selected).toHaveCount(0);
  await page.getByLabel('Count points over').selectOption('production');
  await edit.click();
  await expect(selected).not.toBeChecked();
  await selected.press('Space');
  await page.getByLabel('Choose an effective date').check();
  await expect(save).toBeDisabled();
  await date.fill('2027-03-14T02:30');
  await expect(date).toHaveAttribute('aria-invalid', 'true');
  await expect(save).toBeDisabled();
  await date.fill('2031-06-18T18:30');
  await expect(date).toHaveAccessibleName(/America\/New_York/);
  await page.getByLabel('Policy name').fill('Synthetic summer policy');
  await history.locator('summary').press('Enter');
  await expect(history.getByText('Version 1', { exact: true })).toBeVisible();
  await button(page, 'Preview changes').click();
  await expect(page.getByText(/Compared on/)).toBeVisible();
  expect(writes).toEqual([]);
  await check(page, 'policy-schedule');
  const post = page.waitForResponse(
    (res) =>
      res.url().endsWith('/attendance-policy/versions') &&
      res.request().method() === 'POST',
  );
  await save.press('Enter');
  const result = await post;
  expect(result.status()).toBe(200);
  expect(result.request().postDataJSON()).toEqual({
    ...ATTENDANCE_POLICY_PRESETS.cantori,
    name: 'Synthetic summer policy',
    effectiveAt: '2031-06-18T22:30:00Z',
    adoptProductionIds: [POLICY_PRODUCTIONS.marked],
  });
  await expect(page.getByText(/Version saved|already saved/)).toBeVisible();
  await expect(page.getByLabel('Policy name')).toHaveValue(
    ATTENDANCE_POLICY_PRESETS.cantori.name,
  );
  await expect(
    history.getByText('Synthetic summer policy', { exact: true }),
  ).toBeVisible();
  await expect(history).toContainText('Jun 18, 2031');
  await expect(page.getByText(/Compared on/)).toHaveCount(0);
  await edit.click();
  await expect(selected).not.toBeChecked();
  await expect(date).toHaveCount(0);
  expect(writes).toEqual(['POST']);
  await asOf(page);
  await page.reload();
  await page.getByLabel('Ensemble').selectOption(POLICY_ENSEMBLE);
  await expect(edit).toHaveCount(0);
  await expect(save).toBeDisabled();
  await history.locator('summary').click();
  await expect(history.getByText('Version 1', { exact: true })).toBeVisible();
  await expect(history.getByText('Synthetic summer policy')).toHaveCount(0);
});

test('ensemble editor fills a local draft, marks the refused step and saves through the API', async ({
  page,
  problems,
}) => {
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of (422|409) /,
  );
  await signIn(page);
  await page.goto(appUrl(policy));
  const name = page.getByLabel('Policy name');
  await expect(name).toBeVisible();
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/attendance-policy'))
      requests.push(request.method());
  });
  await button(page, 'Use the Cantori preset').click();
  await expect(name).toHaveValue(ATTENDANCE_POLICY_PRESETS.cantori.name);
  const steps = page.getByLabel('Absence points', { exact: true });
  await expect(steps).toHaveCount(
    ATTENDANCE_POLICY_PRESETS.cantori.steps.length,
  );
  expect(requests).toEqual([]);
  await check(page, 'attendance-policy');
  await steps.nth(1).fill('1');
  const save = button(page, 'Save policy');
  await save.click();
  await expect(steps.nth(1)).toHaveAttribute('aria-invalid', 'true');
  await expect(steps.nth(1)).toHaveAccessibleDescription(/more absence points/);
  await expect(steps.first()).toHaveAttribute('aria-invalid', 'false');
  await check(page, 'attendance-policy-error');
  await steps.nth(1).fill('3.25');
  await page.getByLabel('Count points over').selectOption('rolling_window');
  await page.getByLabel('Window in days').fill('90');
  await name.fill('Synthetic rolling policy');
  await button(page, 'Add step').click();
  await expect(steps).toHaveCount(5);
  await button(page, 'Remove step 5').click();
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await save.click();
  await expect(page.locator('main')).toContainText('Attendance policy saved');
  expect(requests.at(-1)).toBe('GET');
  await expect(name).toHaveValue('Synthetic rolling policy');
  await expect(steps.nth(1)).toHaveValue('3.25');
  await expect(page.getByLabel('Window in days')).toHaveValue('90');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  expect(requests.filter((method) => method === 'PUT')).toHaveLength(2);
  await page.reload();
  await expect(steps.nth(1)).toHaveValue('3.25');
  await expect(page.getByLabel('Window in days')).toHaveValue('90');
  await page.getByLabel('Ensemble').selectOption(POLICY_ENSEMBLE);
  await expect(name).toHaveValue(ATTENDANCE_POLICY_PRESETS.cantori.name);
  await asOf(page);
  const past = page.waitForResponse('**/ensembles/*/attendance-policy');
  await page.reload();
  expect((await past).request().headers()['tactus-as-of']).toBe(snapshot);
  await expect(
    page.getByText(/Viewing Synthetic Alpha as of/).first(),
  ).toBeVisible();
  for (const label of ['Use the Cantori preset', 'Add step', 'Save policy'])
    await expect(button(page, label)).toBeDisabled();
  // An offline hint must never postpone a forced historical submission
  // until after the operator exits time travel.
  const forced = page.waitForResponse(
    (response) =>
      response.url().endsWith('/attendance-policy') &&
      response.request().method() === 'PUT',
  );
  await page.locator('main form').evaluate((form) => {
    window.dispatchEvent(new Event('offline'));
    (form as HTMLFormElement).requestSubmit();
  });
  const refusal = await forced;
  expect(refusal.status()).toBe(409);
  expect(refusal.request().headers()['tactus-as-of']).toBe(snapshot);
  await expect(page.getByRole('alert')).toContainText(
    'You can’t make changes while viewing the past',
  );
  await button(page, 'Exit').click();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(save).toBeEnabled();
  expect(requests.filter((method) => method === 'PUT')).toHaveLength(3);
});

test('member navigation and direct report addresses both honor access', async ({
  page,
}) => {
  await signIn(page, MEMBER);
  await expect(page.locator('h1')).toHaveText('Synthetic Alpha');
  for (const path of [debrief, dashboard, pipeline, policy]) {
    await expect(page.locator('nav a[href="' + path + '"]')).toHaveCount(0);
    await page.goto(appUrl(path));
    await expect(page.locator('h1')).toHaveText(
      "You don't have access to this page",
    );
  }
});

test('report and policy pages localize and reflow', async ({ page }) => {
  await signIn(page);
  for (const [path, ready] of [
    [selected, 'main table'],
    [upcoming, 'main table'],
    [pipeline, 'main ol'],
    [policy, 'main form'],
  ] as const) {
    await page.goto(pseudoUrl(path));
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
    await expect(page.locator(ready).first()).toBeAttached();
    if (path === policy) {
      // Check a seeded ladder even when the save test hasn't run.
      await page.locator('main select').first().selectOption(POLICY_ENSEMBLE);
      const timing = page.locator('section[aria-labelledby="policy-timing"]');
      await timing.getByRole('button').click();
      await expect(timing.getByRole('checkbox')).toHaveCount(5);
      await timing.getByRole('checkbox').first().check();
      await page.locator('main details').last().locator('summary').click();
      await expect(
        page.locator('main details').last().locator('li').first(),
      ).toBeVisible();
      const compare = page.locator(
        'section[aria-labelledby="compare-version"]',
      );
      await compare.getByRole('combobox').first().selectOption({ index: 1 });
      await compare.getByRole('button').click();
      await expect(compare.locator('ol > li')).toHaveCount(4);
      const guidance = page.locator('main textarea');
      const { steps } = ATTENDANCE_POLICY_PRESETS.cantori;
      await expect(guidance).toHaveCount(steps.length);
      for (const [index, step] of steps.entries())
        await expect(guidance.nth(index)).toHaveValue(step.guidance);
      const impact = page.locator('section[aria-labelledby="preview-heading"]');
      await impact
        .getByRole('combobox')
        .selectOption(POLICY_EVENTS.retreat.retreat);
      await impact.getByRole('button').click();
      await expect(impact.locator('ol > li')).toHaveCount(steps.length);
    }
    await expectNoUnlocalizedText(page);
    await expectNoHorizontalScroll(page);
  }
});

test('empty states offer a next action', async ({ page }) => {
  await signIn(page);
  await page.route('**/reports/attendance-events?*', (route) =>
    route.fulfill({ json: { items: [], nextCursor: null, asOf: snapshot } }),
  );
  await page.goto(appUrl(debrief));
  await expect(page.locator('main')).toContainText('No counted events');
  await expect(
    page.getByRole('link', { name: 'View schedule' }),
  ).toHaveAttribute('href', org + '/schedule');
  await page.route('**/api/v1/orgs/*/reports/pipeline', (route) =>
    route.fulfill({
      json: { asOf: snapshot, current: null, next: null, sections: [] },
    }),
  );
  await page.goto(appUrl(pipeline));
  await expect(page.locator('main')).toContainText('No sections yet');
  await expect(button(page, 'Install presets')).toBeEnabled();
  await page.route('**/ensembles/*/attendance-policy', (route) =>
    route.fulfill({ json: { policy: null } }),
  );
  await page.goto(appUrl(policy));
  await expect(
    page.getByRole('link', { name: 'Create a ladder' }),
  ).toBeVisible();
  await expect(page.getByLabel('Policy name')).toHaveValue('');
});
