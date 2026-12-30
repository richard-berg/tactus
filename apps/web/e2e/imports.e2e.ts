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
import {
  credentials,
  failureMessages,
  mockImports,
  org,
  problem,
  root,
  run,
  runId,
  runPath,
  source,
} from './fixtures/imports.ts';

const sources = root + '/sources';
const history = root + '/history';
const review = runPath + '/review';
const automaticWipe = { mode: 'replay', autoCommit: true, wipe: true } as const;
const wipedAt = '2026-11-01T12:01:00Z';
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) =>
  page.getByRole('link', { name, exact: true });
const phase = (page: Page) => page.locator('main [role=status]');
const current = (page: Page) => page.locator('main [aria-current=step]');
const inspect = async (page: Page, name: string) => {
  await expectNoHorizontalScroll(page);
  await expectAccessible(page, 'import-' + name);
};

async function menu(page: Page) {
  const open = button(page, 'Menu');
  if (await open.isVisible()) await open.click();
}

test('admin navigation opens sources without a profile and hides disabled connectors', async ({
  page,
  problems,
}) => {
  const state = await mockImports(page);
  state.profile = null;
  state.sources = [];
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 404 /,
  );
  await page.goto(appUrl('/o/' + org.slug));
  await expect(page.locator('h1')).toHaveText(org.name);
  await menu(page);
  await link(page, 'Import').click();
  await expect(page).toHaveURL(appUrl(sources));
  await expect(page.locator('h1')).toHaveText('Import sources');
  await expect(button(page, 'Add Monday')).toHaveCount(0);
  await expect(button(page, 'Start import')).toBeDisabled();
  await inspect(page, 'new');
  await page.getByRole('radio', { name: /Cantori/ }).check();
  await button(page, 'Save preset').click();
  await expect(button(page, 'Add ChoirGenius')).toBeEnabled();
  expect(state.profile).toMatchObject({ preset: 'cantori' });
  await inspect(page, 'preset');
});

for (const refusal of ['member', 'forbidden'] as const) {
  test('import access denied for ' + refusal, async ({ page, problems }) => {
    const state = await mockImports(page);
    state.admin = refusal === 'forbidden';
    state.forbidden = refusal === 'forbidden';
    if (state.forbidden)
      problems.expected.push(
        /^Failed to load resource: the server responded with a status of 403 /,
      );
    await page.goto(appUrl(runPath));
    await expect(page.locator('h1')).toHaveText(
      "You don't have access to this page",
    );
    if (!state.admin) {
      await menu(page);
      await expect(link(page, 'Import')).toHaveCount(0);
      expect(state.headers).toHaveLength(0);
    }
    await inspect(page, refusal);
  });
}

for (const status of [403, 404]) {
  test(
    'a denied wipe removes history and confirmation after losing access (' +
      String(status) +
      ')',
    async ({ page, problems }) => {
      const state = await mockImports(page);
      state.runs = [run('committed')];
      await page.goto(appUrl(history));
      const totals = '13 created · 3 updated · 1 unchanged';
      await expect(page.locator('main')).toContainText(totals);
      await button(page, 'Wipe and re-import').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('textbox').fill(org.slug);
      const confirm = dialog.getByRole('button', {
        name: 'Wipe and re-import',
      });
      await expect(confirm).toBeEnabled();

      state.admin = false;
      state.refusal = problem(
        status,
        status === 403 ? 'forbidden' : 'not-found',
      );
      if (status === 404) {
        // A revoked login conceals the organization on the recheck, too.
        await page.route('**/api/v1/orgs/*/me', (route) =>
          route.fulfill({
            status: 404,
            contentType: 'application/problem+json',
            json: problem(404, 'not-found'),
          }),
        );
      }
      problems.expected.push(
        status === 403
          ? /^Failed to load resource: the server responded with a status of 403 /
          : /^Failed to load resource: the server responded with a status of 404 /,
      );
      const recheck = page.waitForResponse('**/api/v1/orgs/*/me');
      await confirm.click();
      expect((await recheck).status()).toBe(status === 403 ? 200 : 404);
      await expect(page.locator('h1')).toHaveText(
        status === 403
          ? "You don't have access to this page"
          : "We couldn't find that organization",
      );
      await expect(page.locator('body')).not.toContainText(totals);
      await expect(
        page.locator('main button, main input, main dialog'),
      ).toHaveCount(0);
      await expect(page.locator('nav a[href*="/admin/import"]')).toHaveCount(0);
      expect(state.commands).toEqual(['POST runs']);
      await inspect(page, 'wipe-access-lost-' + String(status));
    },
  );
}

test('a missing source preserves the draft and localized error after admin access is confirmed', async ({
  page,
  problems,
}) => {
  const state = await mockImports(page);
  await page.goto(appUrl(sources));
  await button(page, 'Edit').click();
  const label = page.getByLabel('Source label');
  await label.fill('Draft source');
  state.refusal = problem(404, 'not-found');
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 404 /,
  );
  const recheck = page.waitForResponse('**/api/v1/orgs/*/me');
  const save = button(page, 'Save changes');
  await save.click();
  expect((await recheck).status()).toBe(200);
  await expect(page.getByRole('alert')).toHaveText('We couldn’t find that.');
  await expect(label).toHaveValue('Draft source');
  await expect(save).toBeEnabled();
  expect(state.commands).toEqual(['PATCH sources/' + source().id]);
  await inspect(page, 'missing-source');
});

test('a stale initial import after a concurrent commit directs the admin to import history', async ({
  page,
  problems,
}) => {
  const state = await mockImports(page);
  await page.goto(appUrl(sources));
  const start = button(page, 'Start import');
  await expect(start).toBeEnabled();
  state.runs = [run('committed')];
  state.refusal = problem(409, 'command-rejected', 'wipe_required');
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 409 /,
  );
  await start.click();
  await expect(page.getByRole('alert')).toHaveText(
    'To replace imported data, choose Wipe and re-import in Import history.',
  );
  await expect(link(page, 'Import history')).toHaveAttribute('href', history);
  expect(state.commands).toEqual(['POST runs']);
  await expect(start).toHaveCount(0);
  await inspect(page, 'wipe-required');
});

async function noCredentials(page: Page) {
  expect(
    await page.evaluate(() => {
      const prefix = 'SYNTHETIC-IMPORT-CREDENTIAL-';
      return {
        dom: [
          new XMLSerializer().serializeToString(document.documentElement),
          ...Array.from(
            document.querySelectorAll('input'),
            (input) => input.value,
          ),
        ].some((value) => value.includes(prefix)),
        local: JSON.stringify(localStorage).includes(prefix),
        session: JSON.stringify(sessionStorage).includes(prefix),
        url: location.href.includes(prefix),
        cache: Reflect.get(window, 'testImportCanarySeen') as unknown,
      };
    }),
  ).toEqual({
    dom: false,
    local: false,
    session: false,
    url: false,
    cache: false,
  });
}

test('site validation, pointer errors, transient credentials, polling and initial import', async ({
  page,
  problems,
}) => {
  const state = await mockImports(page);
  state.sources = [];
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 422 /,
  );
  await page.goto(new URL(root, pseudoUrl()).href);
  await expect(page).toHaveURL(new URL(sources, pseudoUrl()).href);
  await button(page, 'Add ChoirGenius').click();
  const site = page.getByLabel('Site URL');
  const date = page.getByLabel('History start date');
  await site.fill('https://example.choirgenius.com.evil.test');
  await date.fill('2022-01-01');
  await button(page, 'Continue to credentials').click();
  await expect(site).toHaveAccessibleDescription(/Use a site address/);
  expect(state.commands).toHaveLength(0);
  await inspect(page, 'invalid-site');
  await site.fill('https://example.choirgenius.com');
  state.refusal = {
    ...problem(422, 'validation-failed'),
    errors: [
      {
        pointer: '/body/config/historyFrom',
        code: 'custom',
        message: 'Untrusted explanation',
      },
    ],
  };
  await button(page, 'Continue to credentials').click();
  await expect(date).toHaveAccessibleDescription(/valid history start date/);
  await expect(site).toHaveAttribute('aria-invalid', 'false');
  await expect(page.locator('main')).not.toContainText('Untrusted');
  await inspect(page, 'pointer');
  state.refusal = null;
  await button(page, 'Continue to credentials').click();
  const user = page.getByLabel('Username');
  const password = page.getByLabel('Password');
  await expect(password).toHaveAttribute('type', 'password');
  await expect(password).toHaveAttribute('autocomplete', 'off');
  expect(state.sourceBody).toEqual({
    connector: 'choirgenius',
    label: 'ChoirGenius',
    config: {
      baseUrl: 'https://example.choirgenius.com',
      historyFrom: '2022-01-01',
    },
  });
  await expect(
    page.getByText('https://example.choirgenius.com', { exact: true }),
  ).toBeVisible();
  await inspect(page, 'credentials');
  const held = Promise.withResolvers<boolean>();
  state.holdCredentials = held.promise;
  try {
    await user.fill(credentials.username);
    await password.fill(credentials.password);
    await button(page, 'Save credentials').click();
    await expect.poll(() => state.credentialRequests).toBe(1);
    await expect(user).toHaveValue('');
    await expect(password).toHaveValue('');
    await noCredentials(page);
  } finally {
    held.resolve(true);
  }
  await expect(page.getByText('Credentials saved')).toBeVisible();
  await expect(phase(page)).toContainText('Untested');
  await noCredentials(page);
  await inspect(page, 'untested');
  const beforeAutomaticCheck = state.sourceReads;
  await page.clock.fastForward(2100);
  await expect
    .poll(() => state.sourceReads)
    .toBeGreaterThan(beforeAutomaticCheck);
  await button(page, 'Check connection').click();
  await expect.poll(() => state.commands.at(-1)).toMatch(/\/check$/);
  const reads = state.sourceReads;
  state.sources = [source()];
  await page.clock.fastForward(2100);
  await expect(phase(page)).toContainText('Connected');
  expect(state.sourceReads).toBeGreaterThan(reads);
  expect(state.credentialRequests).toBe(1);
  await noCredentials(page);
  await inspect(page, 'connected');
  await page.getByRole('radio', { name: /Cantori/ }).check();
  await expect(button(page, 'Start import')).toBeDisabled();
  await page.getByRole('radio', { name: /Generic/ }).check();
  await button(page, 'Start import').click();
  await expect(phase(page)).toHaveText('Queued');
  expect(state.startBody).toEqual({ mode: 'initial', autoCommit: false });
  await inspect(page, 'started');
});

test('enabled Monday uses a fresh token, clears rejections, and preserves board settings through edits', async ({
  page,
  problems,
}) => {
  const state = await mockImports(page);
  state.monday = true;
  state.sources = [];
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 422 /,
  );
  await page.goto(new URL(sources, pseudoUrl()).href);
  await button(page, 'Add Monday').click();
  await page.getByLabel('Workspace ID').fill('987654');
  await inspect(page, 'monday');
  await button(page, 'Continue to credentials').click();
  const token = page.getByLabel('API token');
  await expect(token).toHaveAttribute('type', 'password');
  await expect(token).toHaveAttribute('autocomplete', 'new-password');
  await expect(page.getByText('987654', { exact: true })).toBeVisible();
  expect(state.sourceBody).toEqual({
    connector: 'monday',
    label: 'Monday',
    config: { workspaceId: '987654' },
  });
  state.refusal = {
    ...problem(422, 'validation-failed'),
    errors: [
      {
        pointer: '/body/token',
        code: 'custom',
        message: 'Untrusted explanation',
      },
    ],
  };
  await token.fill(credentials.token);
  await button(page, 'Save credentials').click();
  await expect(token).toHaveAccessibleDescription(/Check the API token/);
  await expect(token).toHaveValue('');
  await noCredentials(page);
  await inspect(page, 'monday-refused');
  state.refusal = null;
  await token.fill(credentials.token);
  await button(page, 'Save credentials').click();
  await expect(page.getByText('Credentials saved')).toBeVisible();
  expect(state.credentialRequests).toBe(2);
  await noCredentials(page);
  await button(page, 'Replace credentials').click();
  await expect(token).toHaveValue('');
  await button(page, 'Cancel').click();
  await button(page, 'Edit').click();
  await page.getByLabel('Source label').fill('Updated source');
  await button(page, 'Save changes').click();
  await expect(page.getByText('Updated source')).toBeVisible();
  expect(state.sourceBody).toEqual({
    label: 'Updated source',
    config: source('ok', 'monday').config,
  });
  await button(page, 'Remove').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await inspect(page, 'remove');
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await expect(button(page, 'Add Monday')).toBeVisible();
  await inspect(page, 'removed');
});

test('a site change without a refetch rejects the stale credential form and requires fresh entry', async ({
  page,
  problems,
}) => {
  const state = await mockImports(page);
  const item = source('untested');
  if (item.connector !== 'choirgenius')
    throw new Error('Expected synthetic site');
  item.hasCredentials = false;
  state.sources = [item];
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 409 /,
  );
  await page.goto(new URL(sources, pseudoUrl()).href);
  await button(page, 'Enter credentials').click();
  const original = item.config.baseUrl;
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  const username = page.getByLabel('Username');
  const password = page.getByLabel('Password');
  await username.fill(credentials.username);
  await password.fill(credentials.password);
  const reads = state.sourceReads;

  // Another admin edits the same uncredentialed source while this tab stays focused.
  item.config.baseUrl = 'https://other.choirgenius.com';
  item.label = 'Changed source';
  await button(page, 'Save credentials').click();
  await expect(page.getByRole('alert')).toContainText(
    'The site changed. No credentials were saved.',
  );
  await expect(page.locator('main')).not.toContainText('Untrusted');
  await expect(page.locator('main')).not.toContainText(item.config.baseUrl);
  await expect(password).toHaveCount(0);
  await noCredentials(page);
  await page.clock.fastForward(6100);
  expect(state.sourceReads).toBe(reads);
  expect(state.credentialSite).toBe(original);
  expect(state.credentialRequests).toBe(1);
  expect(item.hasCredentials).toBe(false);
  await inspect(page, 'site-changed');

  await button(page, 'Reload source').click();
  await expect(page.getByText(item.label)).toBeVisible();
  await button(page, 'Enter credentials').click();
  await expect(
    page.getByText(item.config.baseUrl, { exact: true }),
  ).toBeVisible();
  await expect(username).toHaveValue('');
  await expect(password).toHaveValue('');
  await noCredentials(page);
  expect(state.credentialRequests).toBe(1);
  await inspect(page, 'site-reloaded');
});

test('source refetch discards credentials and removal consent when the target changes', async ({
  page,
}) => {
  const state = await mockImports(page);
  const refocus = async () => {
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
    });
  };
  await page.goto(new URL(sources, pseudoUrl()).href);
  await button(page, 'Replace credentials').click();
  const username = page.getByLabel('Username');
  const password = page.getByLabel('Password');
  await username.fill(credentials.username);
  await password.fill(credentials.password);

  // The same connector now refers to another source, even at the same site.
  const replacement = source();
  replacement.id = '01920000-0000-7000-8000-000000005709';
  replacement.label = 'Replacement source';
  state.sources = [replacement];
  await refocus();
  await expect(page.getByText(replacement.label)).toBeVisible();
  await expect(password).toHaveCount(0);
  await noCredentials(page);
  await button(page, 'Replace credentials').click();
  await expect(username).toHaveValue('');
  await expect(password).toHaveValue('');
  await button(page, 'Cancel').click();

  await button(page, 'Remove').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const another = source('untested');
  another.label = 'Another site';
  another.hasCredentials = false;
  if (another.connector === 'choirgenius')
    another.config.baseUrl = 'https://another.choirgenius.com';
  state.sources = [another];
  await refocus();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(another.label)).toBeVisible();

  // An uncredentialed site can also be changed without replacing its ID.
  await button(page, 'Enter credentials').click();
  await password.fill(credentials.password);
  another.label = 'Moved site';
  if (another.connector === 'choirgenius')
    another.config.baseUrl = 'https://moved.choirgenius.com';
  await refocus();
  await expect(page.getByText(another.label)).toBeVisible();
  await expect(password).toHaveCount(0);
  await noCredentials(page);
  expect(state.commands).toHaveLength(0);
  await inspect(page, 'source-replaced');
});

test('editing history after a completed connection check permits rechecking without idle polling', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.sources = [source('untested')];
  await page.goto(appUrl(sources));
  const check = button(page, 'Check connection');
  await check.click();
  await expect(button(page, 'Checking connection…')).toBeDisabled();
  state.sources = [source()];
  await page.clock.fastForward(2100);
  await expect(phase(page)).toContainText('Connected');
  await expect(check).toBeEnabled();
  await button(page, 'Edit').click();
  await page.getByLabel('History start date').fill('2023-01-01');
  await button(page, 'Save changes').click();
  await expect(phase(page)).toContainText('Untested');
  await expect(check).toBeEnabled();
  const reads = state.sourceReads;
  await page.clock.fastForward(6100);
  expect(state.sourceReads).toBe(reads);
  await check.click();
  await expect(button(page, 'Checking connection…')).toBeDisabled();
  expect(
    state.commands.filter((action) => action.endsWith('/check')),
  ).toHaveLength(2);
  const connected = source();
  connected.connectionCheckedAt = '2026-11-01T12:01:30Z';
  if (connected.connector === 'choirgenius')
    connected.config.historyFrom = '2023-01-01';
  state.sources = [connected];
  await page.clock.fastForward(2100);
  await expect(phase(page)).toContainText('Connected');
  await expect(check).toBeEnabled();
  await inspect(page, 'rechecked');
});

test('all connection failures are identified by text', async ({ page }) => {
  const state = await mockImports(page);
  for (const [status, label] of [
    ['auth_failed', 'Sign-in failed'],
    ['unreachable', 'Unreachable'],
    ['error', 'Error'],
  ] as const) {
    state.sources = [source(status)];
    await page.goto(appUrl(sources));
    await expect(phase(page)).toContainText(label);
    await expect(button(page, 'Start import')).toBeDisabled();
    await inspect(page, 'connection-' + status);
  }
});

test('active redirect and visible-only polling follow fetch, mapping, review and commit to completion', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.runs = [run('queued')];
  await page.goto(appUrl(root));
  await expect(page).toHaveURL(appUrl(runPath));
  await expect(phase(page)).toHaveText('Queued');
  await expect(current(page)).toHaveText('Fetch');
  await inspect(page, 'queued');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    window.dispatchEvent(new Event('visibilitychange'));
  });
  const count = state.readRun;
  state.runs = [run('fetching')];
  await page.clock.fastForward(6100);
  expect(state.readRun).toBe(count);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    window.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(phase(page)).toHaveText('Fetching data');
  const bar = page.getByRole('progressbar', { name: 'Fetching data' });
  await expect(bar).toHaveAttribute('value', '2');
  await expect(bar).toHaveAttribute('max', '8');
  await inspect(page, 'fetch');
  state.runs = [run('mapping')];
  await page.clock.fastForward(2100);
  await expect(current(page)).toHaveText('Map');
  await expect(
    page.getByRole('progressbar', { name: 'Mapping records' }),
  ).not.toHaveAttribute('value');
  await inspect(page, 'map');
  state.runs = [run('awaiting_review', 3)];
  await page.clock.fastForward(2100);
  await expect(current(page)).toHaveText('Review');
  await expect(page.locator('main')).toContainText('3 pending decisions');
  await expect(page.getByText('16', { exact: true })).toBeVisible();
  await expect(button(page, 'Commit (3 pending items)')).toBeDisabled();
  await expect(
    page.getByRole('heading', { name: 'Wipe and re-import' }),
  ).toHaveCount(0);
  await inspect(page, 'pending');
  await link(page, 'Review').click();
  await expect(page).toHaveURL(appUrl(review));
  await expect(page.locator('main')).toContainText('Identity matches');
  await expect(
    page.getByRole('heading', { name: 'Wipe and re-import' }),
  ).toHaveCount(0);
  await inspect(page, 'review');
  state.runs = [run('awaiting_review')];
  await link(page, 'View import').click();
  await expect(button(page, 'Commit')).toBeEnabled();
  await inspect(page, 'ready');
  await button(page, 'Commit').click();
  await expect(phase(page)).toHaveText('Committing changes');
  expect(state.commands).toEqual(['POST runs/' + runId + '/commit']);
  await expect(current(page)).toHaveText('Commit');
  await expect(button(page, 'Cancel')).toHaveCount(0);
  await inspect(page, 'committing');
  state.runs = [run('committed')];
  await page.clock.fastForward(2100);
  await expect(phase(page)).toHaveText('Import complete');
  await expect(page.locator('main dl').first().locator('dd')).toHaveText([
    '12',
    '3',
    '1',
  ]);
  await expect(link(page, 'Browse people')).toHaveAttribute(
    'href',
    '/o/' + org.slug + '/people',
  );
  const stopped = state.readRun;
  await page.clock.fastForward(6100);
  expect(state.readRun).toBe(stopped);
  await inspect(page, 'committed');
});

test('empty import plans are distinct from legacy previews without counts', async ({
  page,
}) => {
  const state = await mockImports(page);
  const preview = run('awaiting_review');
  preview.counts.planned = {};
  state.runs = [preview];
  await page.goto(appUrl(runPath));
  const empty = page.getByText('No records are planned for import.');
  const missing = page.getByText(
    'Record counts aren’t available for this preview.',
  );
  await expect(empty).toBeVisible();
  await expect(missing).toHaveCount(0);
  await inspect(page, 'preview-empty');
  delete preview.counts.planned;
  await page.clock.fastForward(2100);
  await expect(missing).toBeVisible();
  await expect(empty).toHaveCount(0);
  await inspect(page, 'preview-legacy');
});

test('cancel requires confirmation and returns to sources, with the cancelled run still in history', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.runs = [run('mapping')];
  await page.goto(appUrl(runPath));
  await button(page, 'Cancel').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await inspect(page, 'cancel');
  await page.keyboard.press('Escape');
  await expect(button(page, 'Cancel')).toBeFocused();
  expect(state.commands).toHaveLength(0);
  await button(page, 'Cancel').click();
  await button(page, 'Cancel import').click();
  await expect(page).toHaveURL(appUrl(sources));
  expect(state.commands).toEqual(['POST runs/' + runId + '/cancel']);
  await expect(button(page, 'Start import')).toBeEnabled();
  await link(page, 'Import history').click();
  await expect(button(page, 'Wipe and re-import')).toHaveCount(0);
  await page.getByRole('link', { name: /Import cancelled/ }).click();
  await expect(phase(page)).toHaveText('Import cancelled');
  await inspect(page, 'cancelled');
});

test('every worker failure gets localized guidance and an action', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const state = await mockImports(page);
  for (const code of Object.keys(
    failureMessages,
  ) as (keyof typeof failureMessages)[]) {
    state.runs = [run('failed', 0, code)];
    await page.goto(appUrl(runPath));
    await expect(page.getByRole('alert')).toContainText(failureMessages[code]);
    await expect(link(page, 'Start again')).toHaveAttribute('href', sources);
    await inspect(page, 'failed-' + code);
  }
});

test('recovery after a partial commit requires the exact slug even without a successful run', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.runs = [{ ...run('failed', 0, 'internal'), requiresWipe: true }];
  await page.goto(appUrl(runPath));
  const help = page.getByText(
    'To replace imported data, choose Wipe and re-import in Import history.',
  );
  await expect(help).toBeVisible();
  await expect(link(page, 'Start again')).toHaveCount(0);
  await link(page, 'Import sources').click();
  await expect(page.locator('h1')).toHaveText('Import sources');
  await expect(help).toBeVisible();
  await expect(button(page, 'Start import')).toHaveCount(0);
  await inspect(page, 'partial-commit-sources');

  await link(page, 'Import history').click();
  await button(page, 'Wipe and re-import').click();
  const dialog = page.getByRole('dialog');
  const field = dialog.getByRole('textbox');
  const confirm = dialog.getByRole('button', { name: 'Wipe and re-import' });
  await field.fill(org.slug + ' ');
  await expect(confirm).toBeDisabled();
  await field.press('Enter');
  await expect(dialog).toBeVisible();
  expect(state.commands).toEqual([]);
  await field.fill(org.slug);
  await expect(confirm).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await button(page, 'Wipe and re-import').click();
  await expect(field).toHaveValue('');
  await expect(confirm).toBeDisabled();
  expect(state.commands).toEqual([]);
  await field.fill(org.slug);
  await inspect(page, 'partial-commit-wipe');
  await confirm.click();
  await expect(phase(page)).toHaveText('Queued');
  expect(state.startBody).toEqual({ ...automaticWipe, confirmSlug: org.slug });
  expect(state.commands).toEqual(['POST runs']);
  await inspect(page, 'partial-commit-recovery');
});

test('cancelling a replay leaves the earlier partial import gated by a wipe', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.runs = [
    { ...run('cancelled'), ...automaticWipe },
    {
      ...run('failed', 0, 'internal'),
      id: '01920000-0000-7000-8000-000000005700',
      requiresWipe: true,
    },
  ];
  await page.goto(appUrl(runPath));
  await expect(page.getByText(/To replace imported data/)).toBeVisible();
  await expect(link(page, 'Start again')).toHaveCount(0);
  await link(page, 'Import sources').click();
  await expect(page.locator('h1')).toHaveText('Import sources');
  await expect(page.getByText(/To replace imported data/)).toBeVisible();
  await expect(button(page, 'Start import')).toHaveCount(0);
  await link(page, 'Import history').click();
  await expect(button(page, 'Wipe and re-import')).toBeEnabled();
  expect(state.commands).toEqual([]);
  await inspect(page, 'partial-commit-cancelled');
});

test('a failure before committing batches allows a normal retry without a wipe', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.runs = [{ ...run('failed', 0, 'timeout'), requiresWipe: false }];
  await page.goto(appUrl(history));
  await expect(page.getByRole('link', { name: /Import failed/ })).toBeVisible();
  await expect(button(page, 'Wipe and re-import')).toHaveCount(0);
  await link(page, 'Import sources').click();
  await button(page, 'Start import').click();
  await expect(phase(page)).toHaveText('Queued');
  expect(state.startBody).toEqual({ mode: 'initial', autoCommit: false });
  expect(state.commands).toEqual(['POST runs']);
  await inspect(page, 'retry-before-commit');
});

test('history redirect, exact typed slug, destructive scope and localized replay rejections', async ({
  page,
  problems,
}) => {
  const state = await mockImports(page);
  state.runs = [run('committed')];
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 409 /,
    /^Failed to load resource: the server responded with a status of 422 /,
  );
  await page.goto(appUrl(root));
  await expect(page).toHaveURL(appUrl(history));
  await expect(page.locator('main')).toContainText(
    '13 created · 3 updated · 1 unchanged',
  );
  await inspect(page, 'history');
  await button(page, 'Wipe and re-import').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('manual changes');
  await expect(dialog).toContainText('organization admins and their access');
  await expect(dialog).toContainText('can’t be undone');
  const confirm = dialog.getByRole('button', { name: 'Wipe and re-import' });
  const field = dialog.getByRole('textbox');
  for (const slug of [
    '',
    org.slug.toUpperCase(),
    org.slug + ' ',
    org.slug.slice(1),
  ]) {
    await field.fill(slug);
    await expect(confirm).toBeDisabled();
  }
  expect(state.commands).toHaveLength(0);
  await inspect(page, 'wipe');
  await field.fill(org.slug);
  await expect(confirm).toBeEnabled();
  for (const [code, text] of [
    ['confirm_mismatch', 'name doesn’t match'],
    ['nothing_to_replay', 'no committed import'],
    ['org_not_in_evaluation', 'Only an organization in evaluation'],
  ] as const) {
    state.refusal = problem(
      code === 'confirm_mismatch' ? 422 : 409,
      'command-rejected',
      code,
    );
    await confirm.click();
    await expect(dialog.getByRole('alert')).toContainText(text);
    await expect(dialog).not.toContainText('Untrusted');
    await inspect(page, 'wipe-' + code);
  }
  state.refusal = null;
  await confirm.click();
  await expect(phase(page)).toHaveText('Queued');
  expect(state.startBody).toEqual({
    mode: 'replay',
    autoCommit: true,
    wipe: true,
    confirmSlug: org.slug,
  });
  await expect(
    page.getByText(/commits automatically and permanently deletes/),
  ).toBeVisible();
  await inspect(page, 'replay');
});

test('a resumed wipe warns before the last answer and reports a later failure on both pages', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.runs = [{ ...run('awaiting_review', 1), ...automaticWipe }];
  await page.goto(appUrl(root));
  await expect(page).toHaveURL(appUrl(runPath));
  const warning =
    /commits automatically and permanently deletes.*evaluation data.*Saving the last answer can trigger the wipe/;
  await expect(link(page, 'Review')).toHaveAccessibleDescription(warning);
  await expect(button(page, 'Commit (1 pending item)')).toBeDisabled();
  await inspect(page, 'wipe-auto-run');
  await link(page, 'Review').click();
  await expect(page).toHaveURL(appUrl(review));
  await expect(page.getByText(warning)).toBeVisible();
  await inspect(page, 'wipe-auto-review');

  // Another admin completes review and the worker fails after the wipe.
  state.runs = [{ ...run('failed', 0, 'internal'), ...automaticWipe, wipedAt }];
  await page.clock.fastForward(2100);
  await expect(phase(page)).toHaveText('Import failed');
  const failure = page.getByText(
    /import failed after Tactus permanently deleted/,
  );
  await expect(failure.locator('time')).toHaveAttribute('datetime', wipedAt);
  await expect(page.getByText(warning)).toHaveCount(0);
  await inspect(page, 'wipe-failed-review');
  await link(page, 'View import').click();
  await expect(page.getByRole('alert')).toContainText(failureMessages.internal);
  await expect(failure.locator('time')).toHaveAttribute('datetime', wipedAt);
  await inspect(page, 'wipe-failed');
});

test('manual replay explains what Commit deletes before the admin acts', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.runs = [
    { ...run('awaiting_review'), ...automaticWipe, autoCommit: false },
  ];
  await page.goto(appUrl(root));
  const commit = button(page, 'Commit');
  await expect(commit).toBeEnabled();
  await expect(commit).toHaveAccessibleDescription(
    /Choosing Commit permanently deletes.*evaluation data/,
  );
  await expect(page.getByText(/Saving the last answer/)).toHaveCount(0);
  await inspect(page, 'wipe-manual');
  await commit.click();
  await expect(phase(page)).toHaveText('Committing changes');
  await expect(
    page.getByText(/Committing this import permanently deletes/),
  ).toBeVisible();
  await inspect(page, 'wipe-committing');
});

test('live organizations have no wipe action, and post-wipe review cannot cancel', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.org.status = 'live';
  state.runs = [run('committed')];
  await page.goto(appUrl(history));
  await expect(page.locator('main')).toContainText('13 created');
  await expect(button(page, 'Wipe and re-import')).toHaveCount(0);
  await inspect(page, 'live');
  state.org.status = 'evaluation';
  state.runs = [{ ...run('awaiting_review', 1), ...automaticWipe, wipedAt }];
  await page.goto(appUrl(runPath));
  await expect(page.locator('main')).toContainText('The wipe has finished');
  await expect(button(page, 'Cancel')).toHaveCount(0);
  await inspect(page, 'after-wipe');
  await link(page, 'Review').click();
  await expect(page).toHaveURL(appUrl(review));
  await expect(
    page.getByText(/The wipe has finished/).locator('time'),
  ).toHaveAttribute('datetime', wipedAt);
  await inspect(page, 'after-wipe-review');
});

test('invariant 16: time travel disables all import commands and localizes server refusals', async ({
  page,
  problems,
}) => {
  const state = await mockImports(page);
  const instant = '2026-10-01T10:00:00Z';
  await page.addInitScript((id) => {
    sessionStorage.setItem(
      'tactus.asOf.' + id,
      '2026-10-01 10:00:00.000000+00',
    );
  }, org.id);
  for (const path of [sources, runPath, history]) {
    state.runs =
      path === sources
        ? []
        : [run(path === runPath ? 'awaiting_review' : 'committed')];
    await page.goto(appUrl(path));
    await expect(page.locator('main')).toContainText(
      'Exit time travel to make changes.',
    );
    await expect(
      page
        .getByText('Exit time travel to make changes.')
        .filter({ visible: true }),
    ).toHaveCount(1);
    const controls = page.getByRole('main').getByRole('button');
    await expect(controls).toHaveCount(
      path === sources ? 5 : path === runPath ? 2 : 1,
    );
    for (const action of await controls.all()) {
      await expect(action).toBeDisabled();
      await expect(action).toHaveAccessibleDescription(
        'Exit time travel to make changes.',
      );
    }
    await inspect(
      page,
      'past-' +
        (path === sources ? 'sources' : path === history ? 'history' : 'run'),
    );
  }
  expect(state.commands).toHaveLength(0);
  expect(new Set(state.headers)).toEqual(new Set([instant]));
  state.runs = [];
  await button(page, 'Exit').click();
  await link(page, 'Import sources').click();
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 409 /,
  );
  state.refusal = problem(409, 'time-travel-read-only');
  await button(page, 'Start import').click();
  await expect(page.getByRole('alert')).toContainText('Return to today first');
  await expect(page.locator('main')).not.toContainText('Untrusted');
  await inspect(page, 'time-refusal');
});

test('every wizard route localizes under the pseudo-locale and reflows at enlarged text', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.runs = [{ ...run('awaiting_review', 2), ...automaticWipe }];
  state.monday = true;
  state.sources = [source(), source('auth_failed', 'monday')];
  for (const [name, path] of [
    ['sources', sources],
    ['run', runPath],
    ['review', review],
    ['history', history],
  ] as const) {
    await page.goto(pseudoUrl(path));
    await expect(page.locator('main h1')).toBeVisible();
    await expectNoUnlocalizedText(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await inspect(page, 'pseudo-' + name);
  }
});
