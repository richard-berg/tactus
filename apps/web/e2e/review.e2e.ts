import type { Locator, Page } from '@playwright/test';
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
  mockImports,
  org,
  preview,
  problem,
  reviewRevision,
  run,
  runId,
  runPath,
} from './fixtures/imports.ts';
import {
  clusters,
  future,
  hostileName,
  key,
  many,
  reviews,
  rosterOverride,
} from './fixtures/review.ts';

const review = runPath + '/review/';
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });
const card = (page: Page, name: string) =>
  page.getByRole('article', { name, exact: true });
async function open(page: Page, screen: string, items = reviews()) {
  const state = await mockImports(page);
  state.reviews = items;
  state.runs = [preview(items)];
  await page.goto(appUrl(review + screen));
  await expect(page.locator('main article').first()).toBeAttached();
  return state;
}
async function inspect(page: Page, name: string) {
  await expectNoHorizontalScroll(page);
  await expectAccessible(page, 'review-' + name);
}
async function expand(page: Page) {
  for (const entry of await page.locator('main details > summary').all())
    await entry.click();
}

test('people compare both records, preserve focus while mapping and regroup interleaved members by keyboard', async ({
  page,
}) => {
  const state = await open(page, 'people');
  const link = card(page, 'Same name');
  await expect(link.locator('mark')).toHaveText('Same name');
  await expect(link.getByText('Sky Example')).toHaveCount(2);
  await expect(link).toContainText('Changed since last import');
  await expect(page.getByRole('link', { name: 'People 3' })).toBeVisible();
  await inspect(page, 'people');
  state.holdMapping = true;
  const accept = button(link, 'Same person');
  await accept.scrollIntoViewIfNeeded();
  await accept.click();
  await expect(link).toContainText('Updating…');
  await expect.poll(() => state.readRun).toBeGreaterThan(1);
  expect(state.batches[0]).toEqual([
    {
      reviewItemId: state.reviews[0]?.id,
      value: { kind: 'identity.link', value: 'same' },
    },
  ]);
  await inspect(page, 'updating');
  state.holdMapping = false;
  state.runs = [preview(state.reviews)];
  await page.clock.fastForward(2100);
  await expect(link).toContainText('Decided');
  await expect(
    page.getByRole('tab', { name: 'Needs a decision 2' }),
  ).toBeVisible();
  await expect(accept).toBeFocused();
  await expect(accept).toBeInViewport();
  await expect(page.getByRole('link', { name: 'People 2' })).toBeVisible();
  const group = card(page, 'Combined records');
  await expect(
    group.getByRole('combobox', { name: 'Sky B. Example' }),
  ).toHaveValue('1');
  const member = group.getByRole('combobox', { name: 'Sky C. Example' });
  await member.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(button(group, 'Save decision')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(group).toContainText('Decided');
  expect(state.batches[1]?.[0]?.value).toEqual({
    kind: 'identity.partition',
    value: [[key('A')], [key('B'), key('C')]],
  });
  await inspect(page, 'regrouped');
  const disagreement = card(page, 'Section conflicts');
  await button(disagreement, 'S2').click();
  await expect(disagreement).toContainText('Decided');
  expect(state.batches[2]?.[0]?.value).toEqual({
    kind: 'structure.section_disagreement',
    value: 'choirgenius',
  });
  await inspect(page, 'people-decided');
});

test('rejected saves stay visible after leaving the card or collapsing its disclosure', async ({
  page,
  problems,
}) => {
  const state = await open(page, 'people');
  const emails = page.getByRole('tab', { name: 'Matched by email' });
  await emails.click();
  await expand(page);
  const held = Promise.withResolvers<boolean>();
  const started = Promise.withResolvers<boolean>();
  await page.route(
    '**/decisions',
    async (route) => {
      started.resolve(true);
      await held.promise;
      await route.fallback();
    },
    { times: 1 },
  );
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 422 /,
  );
  state.refusal = problem(422, 'command-rejected', 'invalid_value');
  try {
    await button(card(page, 'Matching email'), 'Different people').click();
    await started.promise;
    await page.getByRole('tab', { name: 'Not matched' }).click();
  } finally {
    held.resolve(true);
  }
  const alert = page.locator('main').getByRole('alert');
  await expect(alert).toBeVisible();
  await inspect(page, 'rejected-away');
  await emails.click();
  await expect(alert).toBeVisible();
  await expand(page);
  await expect(card(page, 'Matching email').getByRole('alert')).toBeVisible();
  await expect(alert).toHaveCount(1);
});

test('optional emails, unmatched source text and grid matches use only the allowed actions', async ({
  page,
}) => {
  const state = await open(page, 'people');
  const tab = (name: string) => page.getByRole('tab', { name }).click();
  await tab('Matched by email');
  await expand(page);
  await expect(card(page, 'Shared email')).toContainText('Different people');
  await expect(card(page, 'Email addresses')).toContainText('sky@example.test');
  await expect(card(page, 'Email addresses').getByRole('button')).toHaveCount(
    0,
  );
  await button(card(page, 'Matching email'), 'Different people').click();
  await expect(card(page, 'Matching email')).toContainText('Decided');
  expect(state.batches[0]?.[0]?.value).toEqual({
    kind: 'identity.email_match',
    value: 'different',
  });
  await inspect(page, 'email');
  await tab('Not matched');
  await expand(page);
  await expect(page.getByText(hostileName)).toBeVisible();
  await expect(page.locator('article img')).toHaveCount(0);
  await button(page, 'Skip').click();
  await expect(card(page, 'Unmatched people')).toContainText('Decided');
  expect(state.batches[1]?.[0]?.value).toEqual({
    kind: 'identity.unmatched',
    value: 'skip',
  });
  await inspect(page, 'unmatched');
  await tab('Grid rows');
  await expand(page);
  await page.getByRole('searchbox', { name: 'Assign to…' }).fill('Ash');
  await expect(page.getByRole('button', { name: /Sky Example/ })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: /Ash Example/ }).click();
  await expect(card(page, 'Grid rows')).toContainText('Decided');
  await page.getByRole('searchbox', { name: 'Assign to…' }).fill('Sky');
  await expect(page.getByRole('button', { name: /Ash Example/ })).toHaveCount(
    0,
  );
  await expect(card(page, 'Grid rows')).toContainText(
    'Assigned to Ash Example',
  );
  expect(state.batches[2]?.[0]?.value).toEqual({
    kind: 'attendance.unresolved_row',
    value: { action: 'assign', clusterKey: key('B') },
  });
  expect(page.url()).toBe(appUrl(review + 'people'));
  const stored = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage]),
  );
  expect(stored).not.toMatch(
    /Example|Ash|onerror|synthetic\.account|@example\.test/,
  );
  await inspect(page, 'grid');
});

function unmatchedFixture() {
  const item = reviews().find((item) => item.kind === 'identity.unmatched');
  if (item?.proposal.kind !== 'identity.unmatched')
    throw new Error('Missing unmatched fixture');
  return { item, person: item.proposal.value };
}

test('a blocking email match defaults to different people and keeps a prior manual link', async ({
  page,
}) => {
  const email = reviews().find((row) => row.kind === 'identity.email_match');
  const target = clusters(2)[1];
  if (email?.proposal.kind !== 'identity.email_match' || !target)
    throw new Error('Missing email match fixture');
  email.proposal.value.right.displayName = 'River Example';
  email.blocking = true;
  email.status = 'pending';
  email.defaultValue = { kind: 'identity.email_match', value: 'different' };
  const { item, person } = unmatchedFixture();
  person.displayName = email.proposal.value.left.displayName;
  item.status = 'decided';
  item.decidedValue = {
    kind: 'identity.unmatched',
    value: {
      action: 'link',
      clusterKey: target.clusterKey,
      clusterRevision: target.clusterRevision,
    },
  };
  const state = await open(page, 'people', [item, email]);
  state.clusters = [target];
  const match = card(page, 'Matching email');
  await expect(match).toContainText('Needs a decision');
  await expect(match.getByText('sky@example.test')).toHaveCount(2);
  await expect(button(match, 'Different people')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(button(match, 'Same person')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await inspect(page, 'email-blocking');
  await button(page, 'Accept suggestions for all 1').click();
  await expect(match).toContainText('Decided');
  expect(state.batches).toEqual([
    [
      {
        reviewItemId: email.id,
        value: { kind: 'identity.email_match', value: 'different' },
      },
    ],
  ]);
  await page.getByRole('tab', { name: 'Not matched 1' }).click();
  await expand(page);
  await expect(card(page, 'Unmatched people')).toContainText(
    'Linked to Ash Example',
  );
  await inspect(page, 'email-link-kept');
});

test('an unmatched record links by keyboard across directory pages, replays and resets without persisting the search', async ({
  page,
}) => {
  const { item, person } = unmatchedFixture();
  item.blocking = true;
  item.status = 'pending';
  person.conflict = true;
  const state = await open(page, 'people', [item]);
  state.clusters = clusters(2003);
  const target = state.clusters.at(-1);
  if (!target) throw new Error('Missing link target');
  const record = card(page, 'Unmatched people');
  await expect(record).toContainText('The previous link could not be applied.');
  expect(state.clusterReads).toBe(0);
  await button(record, 'Link to…').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const input = record.getByRole('searchbox', {
    name: 'Search by name or email',
  });
  await expect(input).toBeFocused();
  await expect(record).toContainText('1–5 of 2,002');
  const reads = state.clusterReads;
  expect(reads).toBeGreaterThanOrEqual(11);
  await expect(
    record.getByRole('button', { name: /Link to Singer/ }),
  ).toHaveCount(5);
  await button(record, 'Next matches').click();
  await expect(record).toContainText('6–10 of 2,002');
  await button(record, 'Previous matches').click();
  await input.fill('Own Example');
  await expect(record).toContainText('No matching people.');
  await input.fill('LATE@');
  const match = record.getByRole('button', { name: /Link to Ash Example/ });
  await expect(match).toContainText('ash.late@example.test');
  await input.fill('ash ex');
  await expect(match).toContainText('Monday · Roster 2025-26');
  await expect(record.locator('img')).toHaveCount(0);
  expect(state.clusterReads).toBe(reads);
  await inspect(page, 'link-search');
  state.holdMapping = true;
  await page.keyboard.press('Tab');
  await expect(match).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => state.batches.length).toBe(1);
  expect(state.batches[0]).toEqual([
    {
      reviewItemId: item.id,
      value: {
        kind: 'identity.unmatched',
        value: {
          action: 'link',
          clusterKey: target.clusterKey,
          clusterRevision: target.clusterRevision,
        },
      },
    },
  ]);
  await expect(match).toBeDisabled();
  item.blocking = false;
  delete person.conflict;
  state.holdMapping = false;
  state.runs = [preview(state.reviews)];
  state.clusters.shift();
  await page.clock.fastForward(2100);
  await expect(record).toContainText('Linked to Ash Example');
  await expect(match).toBeEnabled();
  await expect(match).toHaveAttribute('aria-pressed', 'true');
  await expect(match).toBeFocused();
  await expect(page.getByRole('link', { name: 'People 0' })).toBeVisible();
  await input.fill('No possible person');
  await expect(match).toHaveCount(0);
  await expect(record).toContainText('Linked to Ash Example');
  expect(page.url()).toBe(appUrl(review + 'people'));
  const stored = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage, history.state]),
  );
  expect(stored).not.toMatch(
    /ash ex|ash\.late|late@|onerror|synthetic\.account|No possible person/i,
  );
  await inspect(page, 'linked');
  await page.reload();
  await expect(page.locator('main details > summary')).toBeVisible();
  await expand(page);
  await expect(record).toContainText('Linked to Ash Example');
  await expect(input).toHaveCount(0);
  await inspect(page, 'link-replay');
  await button(record, 'Reset to suggestion').click();
  await expect(record).toContainText('Suggested');
  await expect(button(record, 'Import')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(record).not.toContainText('Linked to');
  expect(state.resets).toEqual([[item.id]]);
  await inspect(page, 'link-reset');
});

test('a changed link target with unchanged counts sends no POST and a rejected choice explains conflicting links', async ({
  page,
  problems,
}) => {
  const { item, person } = unmatchedFixture();
  const state = await open(page, 'people', [item]);
  state.clusters = clusters(2);
  const target = state.clusters[1];
  if (!target) throw new Error('Missing link target');
  await expand(page);
  const record = card(page, 'Unmatched people');
  await button(record, 'Link to…').click();
  await expect(
    record.getByRole('button', { name: /Link to Ash Example/ }),
  ).toBeEnabled();
  target.clusterRevision = 'a'.repeat(64);
  target.displayName = 'Ash B. Example';
  await record.getByRole('button', { name: /Link to Ash Example/ }).click();
  await expectStaleItem(page);
  await expect(
    record.getByRole('button', { name: /Link to Ash B. Example/ }),
  ).toBeEnabled();
  expect(state.commands).toEqual([]);
  await inspect(page, 'link-stale');
  // Another admin edits the source while the target directory is loading.
  await page.route(
    '**/review-clusters?**',
    (route) => {
      person.displayName = 'River Example';
      return route.fallback();
    },
    { times: 1 },
  );
  await record.getByRole('button', { name: /Link to Ash B. Example/ }).click();
  await expect(record).toContainText('River Example');
  await expectStaleItem(page);
  expect(state.commands).toEqual([]);
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 422 /,
  );
  state.refusal = problem(422, 'command-rejected', 'invalid_value');
  await button(record, 'Skip').click();
  await expect(record.getByRole('alert')).toContainText(
    'reset that link first',
  );
  await expect(page.locator('main')).not.toContainText('Untrusted');
  await inspect(page, 'link-conflict');
});

test('an unavailable directory offers retry without showing stale people or affecting import choices', async ({
  page,
  problems,
}) => {
  const { item } = unmatchedFixture();
  const state = await open(page, 'people', [item]);
  state.clusters = clusters(2);
  await expand(page);
  const record = card(page, 'Unmatched people');
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 503 /,
  );
  await page.route(
    '**/review-clusters?**',
    (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        json: problem(503, 'unavailable'),
      }),
    { times: 1 },
  );
  await button(record, 'Link to…').click();
  await expect(record.getByRole('alert')).toContainText('couldn’t load people');
  await expect(record).not.toContainText('Untrusted');
  await expect(button(record, 'Import')).toBeEnabled();
  await expect(record.getByRole('button', { name: /Link to Ash/ })).toHaveCount(
    0,
  );
  await inspect(page, 'link-unavailable');
  await button(record, 'Try again').click();
  await expect(
    record.getByRole('button', { name: /Link to Ash/ }),
  ).toBeEnabled();
  expect(state.commands).toEqual([]);
  await inspect(page, 'link-retry');
});

test('existing people must stay separate and a legacy unmatched record still supports Import and Skip', async ({
  page,
}) => {
  const pair = reviews().find((item) => item.kind === 'identity.link');
  if (pair?.proposal.kind !== 'identity.link')
    throw new Error('Missing pair fixture');
  pair.proposal.value.reason = 'existing_entities';
  pair.defaultValue = { kind: 'identity.link', value: 'different' };
  const { item, person } = unmatchedFixture();
  delete person.clusterKey;
  const state = await open(page, 'people', [pair, item]);
  const existing = card(page, 'Two existing people');
  await expect(existing).toContainText('already belong to separate people');
  await expect(button(existing, 'Same person')).toHaveCount(0);
  await button(existing, 'Different people').click();
  await expect(existing).toContainText('Decided');
  expect(state.batches[0]?.[0]?.value).toEqual(pair.defaultValue);
  await inspect(page, 'existing-people');
  await page.getByRole('tab', { name: 'Not matched' }).click();
  await expand(page);
  const record = card(page, 'Unmatched people');
  await expect(record).toContainText('Linking is unavailable');
  await expect(button(record, 'Link to…')).toHaveCount(0);
  await expect(button(record, 'Skip')).toBeEnabled();
  await button(record, 'Import').click();
  await expect(record).toContainText('Decided');
  expect(state.batches[1]?.[0]?.value).toEqual({
    kind: 'identity.unmatched',
    value: 'create',
  });
  expect(state.clusterReads).toBe(0);
  await inspect(page, 'unmatched-legacy');
});

function gridFixture() {
  const grid = reviews().find(
    (item) => item.kind === 'attendance.unresolved_row',
  );
  if (grid?.proposal.kind !== 'attendance.unresolved_row')
    throw new Error('Missing grid fixture');
  return { grid, row: grid.proposal.value };
}

async function expectStaleItem(page: Page) {
  const main = page.locator('main');
  await expect(main).toContainText(
    'This item changed. Your update wasn’t saved.',
  );
  await expect(main).not.toContainText('Updating…');
  await expect(main).not.toContainText('All decisions complete');
}

test('a misspelled grid row with no suggestions can be assigned across directory pages by keyboard', async ({
  page,
}) => {
  const { grid, row } = gridFixture();
  row.rowName = 'Ashh Example';
  row.resolution = 'no_account';
  row.matches = [];
  const state = await open(page, 'people', [grid]);
  state.clusters = clusters(202);
  await expand(page);
  const record = card(page, 'Grid rows');
  await expect(record).toContainText('No suggested matches.');
  await expect(button(record, 'Drop')).toHaveAttribute('aria-pressed', 'true');
  expect(state.clusterReads).toBe(0);
  await inspect(page, 'grid-no-suggestions');
  await button(record, 'Search all people').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const search = record.getByRole('searchbox', {
    name: 'Search by name or email',
  });
  await expect(search).toBeFocused();
  await expect(record).toContainText('1–5 of 202');
  const reads = state.clusterReads;
  expect(reads).toBeGreaterThanOrEqual(2);
  await search.fill('Late@');
  const assign = record.getByRole('button', { name: /Assign to Ash Example/ });
  await expect(assign).toContainText('ash.late@example.test');
  await search.fill('Ash Ex');
  await expect(assign).toContainText('Monday · Roster 2025-26');
  expect(state.clusterReads).toBe(reads);
  await inspect(page, 'grid-directory');
  await page.keyboard.press('Tab');
  await expect(assign).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(record).toContainText('Assigned to Ash Example');
  await expect(assign).toHaveAttribute('aria-pressed', 'true');
  await expect(assign).toBeFocused();
  expect(state.clusterReads).toBeGreaterThan(reads);
  expect(state.batches).toEqual([
    [
      {
        reviewItemId: grid.id,
        value: {
          kind: 'attendance.unresolved_row',
          value: { action: 'assign', clusterKey: key('B') },
        },
      },
    ],
  ]);
  expect(page.url()).toBe(appUrl(review + 'people'));
  const stored = await page.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage, history.state]),
  );
  expect(stored).not.toMatch(/Ash|Late@|synthetic\.account|@example\.test/);
  await page.reload();
  await expect(page.locator('main article').first()).toBeAttached();
  await expand(page);
  await expect(record).toContainText('Assigned to Ash Example');
  await expect(search).toHaveCount(0);
  await inspect(page, 'grid-directory-assigned');
});

test('a reopened ambiguous grid row rejects a changed directory target before saving', async ({
  page,
}) => {
  const { grid, row } = gridFixture();
  grid.blocking = true;
  grid.status = 'pending';
  row.conflict = true;
  const state = await open(page, 'people', [grid]);
  state.clusters = clusters(3);
  const target = state.clusters[1];
  if (!target) throw new Error('Missing directory target');
  const record = card(page, 'Grid rows');
  await button(record, 'Search all people').click();
  const assign = record.getByRole('button', {
    name: /Assign to Singer Example 1/,
  });
  await expect(assign).toBeEnabled();
  target.clusterRevision = 'a'.repeat(64);
  target.displayName = 'River Example';
  await assign.click();
  await expectStaleItem(page);
  await expect(
    record.getByRole('button', { name: /Assign to River Example/ }),
  ).toBeEnabled();
  await expect(button(record, 'Drop')).toHaveAttribute('aria-pressed', 'true');
  expect(state.commands).toEqual([]);
  await inspect(page, 'grid-stale-directory');
});

test('a remap after directory validation cannot redirect a grid assignment', async ({
  page,
}) => {
  const { grid, row } = gridFixture();
  grid.blocking = true;
  grid.status = 'pending';
  row.resolution = 'no_account';
  row.matches = [];
  const state = await open(page, 'people', [grid]);
  state.clusters = clusters(3);
  const target = state.clusters[1];
  if (!target) throw new Error('Missing directory target');
  const record = card(page, 'Grid rows');
  await button(record, 'Search all people').click();
  const assign = record.getByRole('button', {
    name: /Assign to Singer Example 1/,
  });
  await expect(assign).toBeEnabled();
  const reads = state.clusterReads;
  await page.route(
    '**/review-items?**',
    (route) => {
      expect(state.clusterReads).toBeGreaterThan(reads);
      target.clusterRevision = 'b'.repeat(64);
      target.displayName = 'River Example';
      state.reviewPass++;
      return route.fallback();
    },
    { times: 1 },
  );
  await assign.click();
  await expectStaleItem(page);
  expect(state.commands).toEqual([]);
  expect(state.batches).toEqual([]);
  await inspect(page, 'grid-remapped-target');
});

test('a conflicting grid row linked to an account stays restricted to that person or drop', async ({
  page,
}) => {
  const { grid, row } = gridFixture();
  grid.blocking = true;
  grid.status = 'pending';
  row.resolution = 'resolved';
  row.conflict = true;
  row.matches = row.matches.slice(0, 1);
  const state = await open(page, 'people', [grid]);
  const record = card(page, 'Grid rows');
  await expect(record).toContainText('Assign it to that person or drop it.');
  await expect(button(record, 'Search all people')).toHaveCount(0);
  await expect(record.getByRole('searchbox')).toHaveCount(0);
  await expect(button(record, 'Drop')).toBeEnabled();
  await button(record, 'Sky Example').click();
  await expect(record).toContainText('Assigned to Sky Example');
  expect(state.batches[0]?.[0]?.value).toEqual({
    kind: 'attendance.unresolved_row',
    value: { action: 'assign', clusterKey: key('A') },
  });
  expect(state.clusterReads).toBe(0);
  await inspect(page, 'grid-linked');
});

test('replay identifies a saved grid alias absent from the available matches', async ({
  page,
}) => {
  const { grid } = gridFixture();
  const alias = key('Alias-13');
  grid.status = 'decided';
  grid.decidedValue = {
    kind: 'attendance.unresolved_row',
    value: { action: 'assign', clusterKey: alias },
  };
  await open(page, 'people', [grid]);
  await expand(page);
  const row = card(page, 'Grid rows');
  await expect(row).toContainText(
    'Assigned to ' + alias.sourceId + ' · synthetic.account · Alias-13',
  );
  await expect(button(row, 'Drop')).toHaveAttribute('aria-pressed', 'false');
  await expect(button(row, 'Reset to suggestion')).toBeVisible();
  await inspect(page, 'grid-replay');
});

test('a grid assignment stops before writing if a match changed under the same name and review ID', async ({
  page,
}) => {
  const { grid, row } = gridFixture();
  const state = await open(page, 'people', [grid]);
  await expand(page);
  const candidate = page.getByRole('button', { name: /Ash Example/ });
  await expect(candidate).toContainText('synthetic.account · B');
  const match = row.matches.find(({ clusterKey }) => clusterKey.id === 'B');
  if (!match) throw new Error('Missing grid candidate');
  match.clusterKey = key('C');
  await candidate.click();
  await expectStaleItem(page);
  await expect(candidate).toContainText('synthetic.account · C');
  await expect(button(page, 'Drop')).toHaveAttribute('aria-pressed', 'true');
  expect(state.commands).toEqual([]);
  await inspect(page, 'grid-stale-match');
});

test('a grid reset preserves a newer assignment without a POST when review counts are unchanged', async ({
  page,
}) => {
  const { grid } = gridFixture();
  grid.status = 'decided';
  grid.decidedValue = {
    kind: 'attendance.unresolved_row',
    value: { action: 'assign', clusterKey: key('A') },
  };
  const state = await open(page, 'people', [grid]);
  await expand(page);
  const row = card(page, 'Grid rows');
  await expect(row).toContainText('Assigned to Sky Example');
  grid.decidedValue = {
    kind: 'attendance.unresolved_row',
    value: { action: 'assign', clusterKey: key('B') },
  };
  await button(row, 'Reset to suggestion').click();
  await expectStaleItem(page);
  await expect(row).toContainText('Assigned to Ash Example');
  expect(state.commands).toEqual([]);
  await inspect(page, 'grid-stale-reset');
});

test('resolving a reopened grid conflict keeps keyboard focus outside Also applied when blocking clears', async ({
  page,
}) => {
  const { grid, row } = gridFixture();
  const other = gridFixture();
  other.grid.id = '01920000-0000-7000-8000-000000009912';
  other.row.rowName = 'Other Example';
  // A saved assignment to a missing cluster reopens an otherwise optional row.
  grid.blocking = true;
  grid.status = 'pending';
  row.conflict = true;
  const state = await open(page, 'people', [grid, other.grid]);
  state.holdMapping = true;
  const current = card(page, 'Grid rows').filter({ hasText: row.rowName });
  const assign = current.getByRole('button', { name: /Ash Example/ });
  await expect(current).toContainText('This row conflicts with another entry.');
  await assign.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => state.batches.length).toBe(1);
  await expect(current).toContainText('Updating…');
  grid.blocking = false;
  delete row.conflict;
  state.holdMapping = false;
  state.runs = [preview(state.reviews)];
  await page.clock.fastForward(2100);
  await expect(current).toContainText('Assigned to Ash Example');
  await expect(assign).toBeFocused();
  await expect(assign).toBeInViewport();
  await expect(button(current, 'Reset to suggestion')).toBeVisible();
  const summary = page.locator('main details > summary');
  await expect(summary).toHaveText('Also applied (1)');
  await expect(page.getByText(other.row.rowName)).toBeHidden();
  await inspect(page, 'grid-resolved');
  await page.reload();
  await expect(summary).toHaveText('Also applied (2)');
  await inspect(page, 'grid-optional');
});

test('structure previews edits, shows season rejection inline and records a flag as a group', async ({
  page,
  problems,
}) => {
  const state = await open(page, 'structure');
  const conductor = card(page, 'Voice parts').filter({ hasText: 'Conductor' });
  await expect(conductor).toContainText('Needs a decision');
  await inspect(page, 'structure');
  await expand(page);
  await page.getByLabel('Parent section').fill('High voices');
  const tree = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Section preview' }) })
    .last();
  await expect(tree).toContainText('High voices');
  await expect(tree).not.toContainText('SopranoSoprano');
  await inspect(page, 'section-tree');
  const season = card(page, 'Seasons').first();
  await season.getByLabel('Ends on').fill('2026-02-01');
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 422 /,
  );
  state.refusal = problem(422, 'command-rejected', 'invalid_value');
  await button(season, 'Save decision').click();
  await expect(season.getByRole('alert')).toContainText('cannot overlap');
  await expect(page.locator('main')).not.toContainText('Untrusted');
  await inspect(page, 'season-invalid');
  state.refusal = null;
  const flag = card(page, 'Board flags');
  await flag.getByRole('radio', { name: 'Group' }).check();
  await button(flag, 'Save decision').click();
  await expect(flag).toContainText('Decided');
  expect(state.batches[0]?.[0]?.value).toEqual({
    kind: 'taxonomy.monday_flag',
    value: { action: 'group', name: 'Section leader' },
  });
  await inspect(page, 'flag');
});

test('a replayed season conflict shows the prior name and dates above an editable replacement', async ({
  page,
}) => {
  const seasons = reviews().filter((item) => item.kind === 'structure.season');
  const item = seasons[0];
  if (item?.defaultValue.kind !== 'structure.season')
    throw new Error('Missing season fixture');
  item.blocking = true;
  item.status = 'pending';
  item.proposal = {
    kind: 'structure.season',
    value: {
      name: 'Extended winter',
      startsOn: '2025-01-02',
      endsOn: '2026-01-15',
    },
  };
  const state = await open(page, 'structure', seasons);
  const season = card(page, 'Seasons').first();
  await expect(season).toContainText(
    'Your previous season “Extended winter” (Jan 2, 2025 – Jan 15, 2026) conflicts with another season.',
  );
  await expect(season.getByLabel('Name')).toHaveValue('Winter 2025');
  await expect(season.getByLabel('Starts on')).toHaveValue('2025-01-01');
  await expect(season.getByLabel('Ends on')).toHaveValue('2025-12-31');
  await inspect(page, 'season-conflict');
  state.holdMapping = true;
  await season.getByLabel('Name').fill('Extended winter');
  await button(season, 'Save decision').click();
  await expect.poll(() => state.batches.length).toBe(1);
  expect(state.batches[0]).toEqual([
    {
      reviewItemId: item.id,
      value: {
        kind: 'structure.season',
        value: { ...item.defaultValue.value, name: 'Extended winter' },
      },
    },
  ]);
  item.blocking = false;
  item.proposal = item.defaultValue;
  state.holdMapping = false;
  state.runs = [preview(state.reviews)];
  await page.clock.fastForward(2100);
  await expect(season).toContainText('Decided');
  await expect(season).not.toContainText('conflicts with another season');
  await expect(season.getByLabel('Name')).toHaveValue('Extended winter');
  await inspect(page, 'season-resolved');
});

test('schedule shows assigned events, their new production after remapping, standalone totals and event roles', async ({
  page,
}) => {
  const state = await open(page, 'schedule');
  await expand(page);
  await expect(page.getByRole('table')).toContainText('Needs a decision');
  await button(page, 'Spring concert').click();
  const production = card(page, 'Productions');
  await expect(production).toContainText('Monday column · Spring program');
  await expect(page.locator('main')).toContainText('Season Winter 2026');
  await expect(page.locator('main')).not.toContainText(
    'End date falls in Winter 2025',
  );
  const events = page.getByRole('table', { name: /events in this production/ });
  await expect(events.getByRole('row')).toHaveCount(5);
  const moved = events
    .getByRole('row')
    .filter({ hasText: 'Festival rehearsal' });
  await expect(moved).toContainText('May 20, 2025');
  await expect(moved).toContainText('Rehearsal');
  await expect(moved).toContainText('2.50');
  await expect(events).not.toContainText('Festival matinee');
  await inspect(page, 'production');
  await production.getByRole('radio', { name: 'One-off' }).check();
  await production.getByRole('switch').uncheck();
  const unplaced = state.reviews.find(
    (item) => item.kind === 'schedule.unplaced_events',
  );
  const [spring, festival] = state.reviews.filter(
    (item) => item.kind === 'schedule.production',
  );
  if (
    !unplaced ||
    spring?.proposal.kind !== 'schedule.production' ||
    festival?.proposal.kind !== 'schedule.production'
  )
    throw new Error('Missing review fixture');
  const rehearsal = spring.proposal.value.events?.find(
    ({ title }) => title === 'Festival rehearsal',
  );
  if (!rehearsal || !festival.proposal.value.events)
    throw new Error('Missing event fixture');
  state.holdMapping = true;
  const save = button(production, 'Save decision');
  await save.click();
  await expect.poll(() => state.batches.length).toBe(1);
  await expect(production).toContainText('Updating…');
  spring.proposal.value.events = [];
  festival.proposal.value.events.unshift(rehearsal);
  unplaced.proposal = { kind: 'schedule.unplaced_events', value: { count: 5 } };
  state.holdMapping = false;
  state.runs = [preview(state.reviews)];
  await page.clock.fastForward(2100);
  await expect(production).toContainText('Decided');
  await expect(save).toBeFocused();
  await expect(page.locator('main')).toContainText(
    'No events are assigned to this production.',
  );
  await expect(events).toHaveCount(0);
  await expect(card(page, 'Standalone events')).toContainText('5 events');
  expect(state.batches[0]?.[0]?.value).toEqual({
    kind: 'schedule.production',
    value: { kind: 'one_off', include: false, name: 'Spring concert' },
  });
  await inspect(page, 'production-empty');
  await button(page, 'Festival set').click();
  await expect(production).toContainText(
    'ChoirGenius event cluster · Festival matinee',
  );
  await expect(events.getByRole('row')).toHaveCount(3);
  await expect(moved).toContainText('Festival rehearsal');
  await expect(events).toContainText('Festival matinee');
  await expect(events).not.toContainText('Spring evening');
  await inspect(page, 'production-remapped');
  await button(page, 'Event type 8').click();
  const type = card(page, 'Event types');
  await type.getByRole('radio', { name: 'Rehearsal' }).check();
  await type.getByRole('switch').check();
  await type.getByLabel('Default weight').fill('2.50');
  await button(type, 'Save decision').click();
  await expect(type).toContainText('Decided');
  expect(state.batches[1]?.[0]?.value).toMatchObject({
    kind: 'schedule.event_type',
    value: {
      productionRole: 'rehearsal',
      tracksAttendance: true,
      defaultWeight: '2.50',
    },
  });
  await expect(page.getByRole('link', { name: 'Schedule 0' })).toBeVisible();
  await inspect(page, 'event-types');
  const rules = card(page, 'Weight rules');
  await button(rules, 'Add row').click();
  await rules.getByLabel('Title contains').last().fill('Final');
  await rules.getByRole('spinbutton').last().fill('2');
  await button(rules, 'Save decision').click();
  await expect(rules).toContainText('Decided');
  expect(state.batches[2]?.[0]?.value).toMatchObject({
    kind: 'schedule.weight_rules',
    value: {
      rules: [
        { titleContains: 'Dress', weight: 1.5 },
        { titleContains: 'Final', weight: 2 },
      ],
    },
  });
  await inspect(page, 'weight-rules');
});

test('an older production preview distinguishes missing details from an empty event list', async ({
  page,
}) => {
  const items = reviews().filter(
    (item) =>
      item.kind === 'structure.season' || item.kind === 'schedule.production',
  );
  for (const { proposal } of items) {
    if (proposal.kind === 'schedule.production') {
      delete proposal.value.source;
      delete proposal.value.season;
      delete proposal.value.events;
    }
  }
  const state = await mockImports(page);
  state.reviews = items;
  state.runs = [preview(items)];
  await page.goto(appUrl(review + 'schedule'));
  await expect(page.locator('main details > summary')).toBeVisible();
  await expand(page);
  await button(page, 'Spring concert').click();
  await expect(page.locator('main')).toContainText(
    'End date falls in Winter 2025',
  );
  await expect(page.locator('main')).toContainText(
    'Individual events aren’t available here.',
  );
  await expect(page.locator('main')).not.toContainText(
    'No events are assigned',
  );
  await expect(card(page, 'Productions')).toContainText(
    'Source label · Spring program',
  );
  await inspect(page, 'production-legacy');
});

test('Enter in an audition name keeps focus on Save decision throughout remapping', async ({
  page,
}) => {
  const state = await open(
    page,
    'values',
    reviews().filter((item) => item.kind === 'auditions.result_label'),
  );
  state.holdMapping = true;
  const result = card(page, 'Audition results');
  const name = result.getByRole('textbox', { name: 'Name' });
  const save = button(result, 'Save decision');
  await name.fill('Shortlisted');
  await page.keyboard.press('Enter');
  await expect.poll(() => state.batches.length).toBe(1);
  await expect(name).toBeDisabled();
  await expect(save).toBeFocused();
  state.holdMapping = false;
  state.runs = [preview(state.reviews)];
  await page.clock.fastForward(2100);
  await expect(result).toContainText('Decided');
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue('Shortlisted');
  await expect(save).toBeFocused();
  await expect(save).toBeInViewport();
  expect(state.batches[0]?.[0]?.value).toEqual({
    kind: 'auditions.result_label',
    value: { name: 'Shortlisted', category: 'scheduled' },
  });
  await inspect(page, 'values-keyboard');
});

test('generic editors use schema widgets and replay shows stored choices and reset', async ({
  page,
}) => {
  const state = await open(page, 'values');
  await expand(page);
  await expect(card(page, 'Audition results').getByRole('radio')).toHaveCount(
    7,
  );
  const season = card(page, 'Audition seasons');
  await season.getByRole('radio', { name: 'Assign season' }).check();
  await season.getByRole('combobox').selectOption('Winter 2026');
  await expect(card(page, 'Audition fields').getByRole('radio')).toHaveCount(4);
  await expect(
    card(page, 'Roster statuses').getByLabel('Hex code'),
  ).toHaveValue('#227799');
  await expect(card(page, 'RSVP values').getByRole('radio')).toHaveCount(20);
  const attendance = card(page, 'Attendance values');
  await expect(attendance.getByLabel('Flag in debrief')).toHaveCount(2);
  await button(attendance, 'Add row').click();
  await expect(attendance.getByLabel('Flag in debrief')).toHaveCount(3);
  await attendance.getByRole('button', { name: 'Remove row' }).last().click();
  await expect(card(page, 'Skipped entries').getByRole('button')).toHaveCount(
    0,
  );
  const replay = card(page, 'Performance roster override');
  await expect(replay.getByRole('switch')).not.toBeChecked();
  await expect(replay.getByLabel('Label')).toHaveValue('Part time');
  await inspect(page, 'values');
  await button(replay, 'Reset to suggestion').click();
  await expect(replay).toContainText('Suggested');
  await expect(replay.getByRole('switch')).toBeChecked();
  await expect(replay.getByLabel('Label')).toHaveValue('Partial');
  expect(state.resets).toEqual([
    [
      state.reviews.find((item) => item.kind === 'rosters.partial_override')
        ?.id,
    ],
  ]);
  await inspect(page, 'reset');
});

test('a roster override can save the default label and preserves spaces in a custom nonblank label', async ({
  page,
}) => {
  const item = rosterOverride();
  const state = await open(page, 'values', [item]);
  await expand(page);
  const rule = card(page, 'Performance roster override');
  const enabled = rule.getByRole('switch');
  const label = rule.getByLabel('Label');
  const save = button(rule, 'Save decision');
  await expect(rule).toContainText('their ChoirGenius forecast is 0');
  await expect(label).toHaveValue('Partial');
  await enabled.uncheck();
  await save.click();
  await expect(rule).toContainText('Decided');
  expect(state.batches[0]).toEqual([
    {
      reviewItemId: item.id,
      value: {
        kind: 'rosters.partial_override',
        value: { enabled: false, label: 'Partial' },
      },
    },
  ]);
  await inspect(page, 'roster-override');
  await enabled.check();
  await label.fill('   ');
  await save.click();
  await expect(rule.locator('input:invalid')).toHaveCount(1);
  expect(state.batches).toHaveLength(1);
  await label.fill(' Part time ');
  await save.click();
  await expect.poll(() => state.batches.length).toBe(2);
  await expect(label).toBeEnabled();
  await expect(label).toHaveValue(' Part time ');
  expect(state.batches[1]).toEqual([
    {
      reviewItemId: item.id,
      value: {
        kind: 'rosters.partial_override',
        value: { enabled: true, label: ' Part time ' },
      },
    },
  ]);
  await inspect(page, 'roster-custom');
});

test('a leave conflict explains how to keep the local setting and save a renamed attendance option and grid entry', async ({
  page,
}) => {
  const item = reviews().find((row) => row.kind === 'attendance.values');
  if (
    item?.proposal.kind !== 'attendance.values' ||
    item.defaultValue.kind !== 'attendance.values'
  )
    throw new Error('Missing attendance fixture');
  // The choir uses “Absent” for excused leave, but the import counts it as an absence.
  item.blocking = true;
  item.status = 'pending';
  item.proposal.value.conflictingLeaveValue = 'Absent';
  const state = await open(page, 'values', [item]);
  const attendance = card(page, 'Attendance values');
  await expect(attendance).toContainText('Mapping preset · Generic');
  await expect(attendance).toContainText(
    'The import conflicts with your choir’s leave value “Absent”. To keep that setting, rename the imported value under Attendance options. Under Grid entries, update any fields that use its old name, then save the decision.',
  );
  await inspect(page, 'leave-conflict');
  const name = 'Imported absence';
  await attendance.getByRole('textbox', { name: 'Name' }).last().fill(name);
  await attendance.getByLabel('Grid value 0', { exact: true }).fill(name);
  state.holdMapping = true;
  await button(attendance, 'Save decision').click();
  await expect.poll(() => state.batches.length).toBe(1);
  const { defs, map } = item.defaultValue.value;
  expect(state.batches[0]).toEqual([
    {
      reviewItemId: item.id,
      value: {
        kind: 'attendance.values',
        value: {
          defs: [defs[0], { ...defs[1], name }],
          map: { ...map, 0: name },
        },
      },
    },
  ]);
  item.blocking = false;
  delete item.proposal.value.conflictingLeaveValue;
  state.holdMapping = false;
  state.runs = [preview(state.reviews)];
  await page.clock.fastForward(2100);
  await expect(attendance).toContainText('Decided');
  await expect(attendance).not.toContainText('leave value');
  await expect(
    attendance.getByLabel('Grid value 0', { exact: true }),
  ).toHaveValue(name);
  await inspect(page, 'leave-resolved');
});

test('unfamiliar kinds are read-only except for accepting the supplied default', async ({
  page,
}) => {
  const item = future();
  const state = await open(page, 'values', [item]);
  const unknown = card(page, 'Other mapping');
  await expect(unknown).toContainText('New source');
  await expect(unknown).toContainText('Saved mapping');
  await expect(unknown.getByRole('textbox')).toHaveCount(0);
  await expect(button(unknown, 'Accept suggestion')).toHaveCount(0);
  await inspect(page, 'unknown-replay');
  await button(unknown, 'Reset to suggestion').click();
  await expect(unknown).toContainText('New mapping');
  await expect(unknown.getByRole('textbox')).toHaveCount(0);
  expect(state.resets).toEqual([[item.id]]);
  expect(state.batches).toEqual([]);
  await inspect(page, 'unknown');
  await button(unknown, 'Accept suggestion').click();
  await expect(unknown).toContainText('Decided');
  await expect(unknown).toBeFocused();
  await expect(button(unknown, 'Accept suggestion')).toHaveCount(0);
  await expect(button(unknown, 'Reset to suggestion')).toBeVisible();
  expect(state.batches[0]?.[0]?.value).toEqual({
    kind: 'future.import',
    value: 'New mapping',
  });
  await inspect(page, 'unknown-decided');
});

test('a direct review link warns before automatic deletion and reports a failure after the wipe', async ({
  page,
}) => {
  const state = await mockImports(page);
  const replay = { mode: 'replay', autoCommit: true, wipe: true } as const;
  state.reviews = many(2);
  state.runs = [{ ...preview(state.reviews), ...replay }];
  await page.goto(appUrl(review + 'people'));
  const warning = /Saving the last answer can trigger the wipe/;
  const answer = button(page, 'Different people').first();
  await expect(answer).toHaveAccessibleDescription(warning);
  await answer.click();
  const last = button(page, 'Accept suggestions for all 1');
  await expect(last).toBeEnabled();
  await expect(last).toHaveAccessibleDescription(warning);
  await expect(page.getByText(warning)).toBeVisible();
  await inspect(page, 'wipe-auto-editor');

  state.holdMapping = true;
  await last.click();
  await expect.poll(() => state.batches.length).toBe(2);
  await expect(page.locator('main')).toContainText('Updating…');
  await expect(page.getByText(warning)).toBeVisible();
  const wipedAt = '2026-11-01T12:01:00Z';
  state.runs = [{ ...run('failed', 0, 'internal'), ...replay, wipedAt }];
  await page.clock.fastForward(2100);
  const failure = page.getByText(
    /import failed after Tactus permanently deleted/,
  );
  await expect(failure.locator('time')).toHaveAttribute('datetime', wipedAt);
  await expect(page.getByText(warning)).toHaveCount(0);
  await expect(page.locator('main article')).toHaveCount(0);
  await inspect(page, 'wipe-failed-editor');
});

test('bulk confirms the original 1,200 suggestions in three batches and unlocks commit', async ({
  page,
}) => {
  const state = await open(page, 'people', many(1200));
  state.holdMapping = true;
  await button(page, 'Accept suggestions for all 1,200').click();
  await expect(page.locator('main')).toContainText(
    '500 of 1,200 decisions saved',
  );
  await expect.poll(() => state.readRun).toBeGreaterThan(1);
  expect(state.batches).toHaveLength(1);
  await inspect(page, 'bulk');
  state.holdMapping = false;
  state.runs = [preview(state.reviews)];
  await page.clock.fastForward(2100);
  await expect(page.locator('main')).toContainText('All decisions complete', {
    timeout: 15000,
  });
  expect(state.batches.map((batch) => batch.length)).toEqual([500, 500, 200]);
  await expect(
    page.getByRole('tab', { name: 'Needs a decision 0' }),
  ).toBeVisible();
  await expect(button(page, 'Reset to suggestion').first()).toBeVisible();
  expect(state.batches.flat()).toEqual(
    state.reviews.map((item) => ({
      reviewItemId: item.id,
      value: item.defaultValue,
    })),
  );
  await inspect(page, 'bulk-complete');
  await page.getByRole('link', { name: 'View import' }).click();
  await expect(button(page, 'Commit')).toBeEnabled();
  await inspect(page, 'commit');
});

test('bulk preflight preserves another admin’s answer even when the item keeps its ID', async ({
  page,
}) => {
  const state = await open(page, 'people', many(2));
  const first = state.reviews[0];
  if (!first) throw new Error('Missing review');
  first.status = 'decided';
  first.decidedValue = { kind: 'identity.link', value: 'different' };
  // The last run poll still shows both as pending when the admin clicks.
  await page.route(
    '**/review-items?*',
    async (route) => {
      state.runs = [preview(state.reviews)];
      await route.fallback();
    },
    { times: 1 },
  );
  await button(page, 'Accept suggestions for all 2').click();
  await expect(page.locator('main')).toContainText('The suggestions changed');
  await expect(page.getByRole('link', { name: 'People 1' })).toBeVisible();
  await expect(
    button(card(page, 'Same name').first(), 'Different people'),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(state.commands).toEqual([]);
  await inspect(page, 'stale-before-save');
});

for (const action of ['decisions', 'decisions/reset']) {
  test(`an intervening answer after preflight stops ${action} without retrying`, async ({
    page,
    problems,
  }) => {
    const [item] = many(1);
    if (item?.defaultValue.kind !== 'identity.link')
      throw new Error('Missing link suggestion');
    item.status = 'decided';
    item.decidedValue = item.defaultValue;
    const state = await open(page, 'people', [item]);
    // A completed remap leaves the displayed item unchanged. The write must
    // use the revision read during preflight, even with identical counts.
    state.reviewPass++;
    problems.expected.push(
      /^Failed to load resource: the server responded with a status of 409 /,
    );
    await page.route(
      '**/' + action,
      async (route) => {
        expect(route.request().postDataJSON()).toMatchObject({
          expectedReviewRevision: reviewRevision(2),
        });
        state.reviewPass++;
        item.decidedValue = { kind: 'identity.link', value: 'different' };
        await route.fallback();
      },
      { times: 1 },
    );
    const save = action === 'decisions' ? 'Same person' : 'Reset to suggestion';
    await button(page, save).click();
    const main = page.locator('main');
    await expect(main).toContainText(
      'This item changed. Your update wasn’t saved.',
    );
    await expect(button(page, 'Different people')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(button(page, save)).toBeEnabled();
    await expect(main).not.toContainText('All decisions complete');
    await expect(main.getByRole('alert')).toHaveCount(0);
    expect(state.commands).toHaveLength(1);
    expect(state.batches).toEqual([]);
    expect(state.resets).toEqual([]);
    await inspect(page, action === 'decisions' ? 'stale-write' : 'stale-reset');
    await button(page, save).click();
    await expect(main).not.toContainText('This item changed');
    if (action === 'decisions')
      await expect(main).toContainText('All decisions complete');
    else
      await expect(
        page.getByRole('tab', { name: 'Needs a decision 1' }),
      ).toBeVisible();
    expect(state.commands).toHaveLength(2);
  });
}

test('a run poll recovers an interrupted preview even if the counts stay the same', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.reviews = many(1);
  state.runs = [preview(state.reviews)];
  let interrupted = 0;
  await page.route(
    '**/review-items?*',
    async (route) => {
      interrupted++;
      await route.fulfill({
        json: { items: state.reviews, nextCursor: null, reviewRevision: null },
      });
    },
    { times: 2 },
  );
  await page.goto(appUrl(review + 'people'));
  await expect.poll(() => interrupted).toBe(2);
  await expect(page.locator('main article')).toHaveCount(0);
  await page.clock.fastForward(2100);
  await expect(button(page, 'Same person')).toBeEnabled();
  expect(state.commands).toEqual([]);
  await inspect(page, 'preview-recovered');
});

test('a run poll refreshes decisions when another admin finishes mapping between polls', async ({
  page,
}) => {
  const state = await open(page, 'people', many(1));
  const item = state.reviews[0];
  if (item?.defaultValue.kind !== 'identity.link')
    throw new Error('Missing link suggestion');
  item.status = 'decided';
  item.decidedValue = item.defaultValue;
  state.runs = [preview(state.reviews)];
  await page.clock.fastForward(2100);
  await expect(
    page.getByRole('tab', { name: 'Needs a decision 0' }),
  ).toBeVisible();
  await expect(button(page, 'Reset to suggestion')).toBeVisible();
  expect(state.commands).toEqual([]);
  await inspect(page, 'other-admin');
});

for (const [action, status] of [
  ['decisions', 403],
  ['decisions/reset', 404],
] as const) {
  test(`a denied ${action} request hides proposals and import navigation without waiting for a run refresh`, async ({
    page,
    problems,
  }) => {
    const [item] = many(1);
    if (item?.defaultValue.kind !== 'identity.link')
      throw new Error('Missing link suggestion');
    item.status = 'decided';
    item.decidedValue = item.defaultValue;
    const state = await open(page, 'people', [item]);
    await expect(page.locator('main')).toContainText('Singer Example 1');
    problems.expected.push(
      status === 403
        ? /^Failed to load resource: the server responded with a status of 403 /
        : /^Failed to load resource: the server responded with a status of 404 /,
    );
    const held = Promise.withResolvers<boolean>();
    await page.route('**/imports/runs/**', async (route) => {
      if (route.request().method() === 'POST') {
        // Lose access between the successful preflight and the write.
        state.admin = false;
        state.refusal = problem(
          status,
          status === 403 ? 'forbidden' : 'not-found',
        );
      } else if (!state.admin) await held.promise;
      await route.fallback();
    });
    try {
      const save =
        action === 'decisions' ? 'Different people' : 'Reset to suggestion';
      await button(page, save).click();
      await expect(page.locator('h1')).toHaveText(
        "You don't have access to this page",
      );
      await expect(page.locator('body')).not.toContainText('Singer Example 1');
      const menu = button(page, 'Menu');
      if (await menu.isVisible()) await menu.click();
      await expect(page.locator('nav a[href*="/admin/import"]')).toHaveCount(0);
      expect(state.commands).toEqual(['POST runs/' + runId + '/' + action]);
    } finally {
      held.resolve(true);
    }
  });
}

test('a removed decision target shows a page alert at zero pending and a new save clears it', async ({
  page,
  problems,
}) => {
  const [removed, retained] = many(2);
  if (!removed || retained?.defaultValue.kind !== 'identity.link')
    throw new Error('Missing review pair');
  retained.status = 'decided';
  retained.decidedValue = retained.defaultValue;
  const state = await open(page, 'people', [removed, retained]);
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 404 /,
  );
  await page.route(
    '**/decisions',
    async (route) => {
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toMatchObject({
        decisions: [{ reviewItemId: removed.id }],
      });
      state.reviews = [retained];
      state.runs = [preview(state.reviews)];
      await route.fulfill({
        status: 404,
        contentType: 'application/problem+json',
        json: problem(404, 'not-found'),
      });
    },
    { times: 1 },
  );
  const main = page.locator('main');
  await button(
    card(page, 'Same name').filter({ hasText: 'Singer Example 1' }),
    'Different people',
  ).click();
  await expect(main).not.toContainText('Singer Example 1');
  await expect(page.getByRole('link', { name: 'People 0' })).toBeVisible();
  await expect(main.getByRole('alert')).toHaveText('We couldn’t find that.');
  await expect(main).not.toContainText('Untrusted');
  await expect(main).not.toContainText('All decisions complete');
  await inspect(page, 'removed-target');
  await button(card(page, 'Same name'), 'Different people').click();
  await expect(main).toContainText('All decisions complete');
  await expect(main.getByRole('alert')).toHaveCount(0);
  expect(state.batches).toEqual([
    [
      {
        reviewItemId: retained.id,
        value: { kind: 'identity.link', value: 'different' },
      },
    ],
  ]);
  await inspect(page, 'save-recovered');
});

test('a lost decision response refreshes even if counts stayed the same and never retries', async ({
  page,
  problems,
}) => {
  const items = many(1);
  const item = items[0];
  if (item?.defaultValue.kind !== 'identity.link')
    throw new Error('Missing link suggestion');
  item.status = 'decided';
  item.decidedValue = item.defaultValue;
  await open(page, 'people', items);
  problems.expected.push(/^Failed to load resource: net::ERR_FAILED/);
  let posts = 0;
  await page.route('**/decisions', async (route) => {
    posts++;
    item.decidedValue = { kind: 'identity.link', value: 'different' };
    await route.abort();
  });
  const different = button(page, 'Different people');
  await expect(different).toHaveAttribute('aria-pressed', 'false');
  await different.click();
  await expect(page.getByRole('alert')).toContainText(
    'Couldn’t reach the server',
  );
  await expect(different).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('main')).not.toContainText(
    'All decisions complete',
  );
  expect(posts).toBe(1);
  await inspect(page, 'uncertain-save');
});

test('a resumed bulk save waits for the focus probe and stops if the viewer cannot be confirmed', async ({
  page,
  problems,
}) => {
  const state = await open(page, 'people', many(501));
  state.holdMapping = true;
  await button(page, 'Accept suggestions for all 501').click();
  await expect(page.locator('main')).toContainText(
    '500 of 501 decisions saved',
  );
  await expect.poll(() => state.readRun).toBeGreaterThan(1);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    });
    window.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(2100);
  const before = state.readRun;
  state.holdMapping = false;
  state.runs = [preview(state.reviews)];
  const held = Promise.withResolvers<boolean>();
  const path = '**/api/v1/session';
  problems.expected.push(
    /^Failed to load resource: the server responded with a status of 503 /,
  );
  await page.route(path, async (route) => {
    await held.promise;
    await route.fulfill({ status: 503, json: problem(503, 'internal-error') });
  });
  try {
    const probe = page.waitForRequest(path);
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'visibilityState');
      window.dispatchEvent(new Event('visibilitychange'));
    });
    await probe;
    await page.clock.fastForward(4100);
    expect(state.readRun).toBe(before);
    expect(state.batches).toHaveLength(1);
  } finally {
    held.resolve(true);
  }
  await expect(page.getByRole('alert')).toContainText(
    'We couldn’t confirm your session',
  );
  await expect(page.getByRole('article')).toHaveCount(0);
  await page.clock.fastForward(4100);
  expect(state.readRun).toBe(before);
  expect(state.batches).toHaveLength(1);
  await inspect(page, 'unconfirmed-session');
  await page.unroute(path);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    page.getByRole('tab', { name: 'Needs a decision 1' }),
  ).toBeVisible();
  expect(state.batches).toHaveLength(1);
  await inspect(page, 'restored-session');
});

test('a remap that replaces a pending item interrupts a bulk operation', async ({
  page,
}) => {
  const state = await open(page, 'people', many(501));
  state.holdMapping = true;
  await button(page, 'Accept suggestions for all 501').click();
  await expect.poll(() => state.readRun).toBeGreaterThan(1);
  const changed = state.reviews.at(-1);
  if (!changed) throw new Error('Missing review');
  changed.id = '01920000-0000-7000-8000-000000009911';
  state.runs = [preview(state.reviews)];
  await page.clock.fastForward(2100);
  await expect(page.locator('main')).toContainText('The suggestions changed');
  expect(state.batches).toHaveLength(1);
  await expect(
    page.getByRole('tab', { name: 'Needs a decision 1' }),
  ).toBeVisible();
  const jump = button(page, 'Go to the first pending decision');
  await jump.focus();
  await page.keyboard.press('Enter');
  const remaining = card(page, 'Same name').filter({
    hasText: 'Singer Example 501',
  });
  await expect(remaining).toBeFocused();
  await expect(remaining).toBeInViewport({ ratio: 1 });
  await expect(button(remaining, 'Different people')).toBeInViewport({
    ratio: 1,
  });
  await inspect(page, 'changed-batch');
});

test('the virtual people list scrolls through 2,000 reviews without a long task over 200 ms', async ({
  page,
}) => {
  const state = await open(page, 'people', many(2000));
  const list = page.getByRole('list', { name: 'People' });
  expect(state.reads).toBe(10);
  expect(await list.getByRole('article').count()).toBeLessThan(30);
  const durations = await list.evaluate(async (node) => {
    const elapsed: number[] = [];
    const observer = new PerformanceObserver((entries) => {
      for (const task of entries.getEntries()) elapsed.push(task.duration);
    });
    observer.observe({ type: 'longtask' });
    for (let i = 1; i <= 16; ++i) {
      node.scrollTop = (node.scrollHeight * i) / 16;
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
    for (const task of observer.takeRecords()) elapsed.push(task.duration);
    observer.disconnect();
    return elapsed;
  });
  expect(Math.max(0, ...durations)).toBeLessThanOrEqual(200);
  await expect(
    list.getByText('Singer Example 2000', { exact: true }).first(),
  ).toBeAttached();
  await inspect(page, 'people-large');
});

test('review links and decisions require an admin and time travel remains read-only', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.reviews = reviews();
  state.runs = [preview(state.reviews)];
  state.admin = false;
  await page.goto(appUrl(review + 'people'));
  await expect(page.locator('h1')).toContainText("You don't have access");
  expect(state.reads).toBe(0);
  await inspect(page, 'forbidden');
  state.admin = true;
  await page.addInitScript((orgId) => {
    sessionStorage.setItem(
      'tactus.asOf.' + orgId,
      '2026-10-01 10:00:00.000000+00',
    );
  }, org.id);
  await page.goto(appUrl(review + 'people'));
  await expect(button(page, 'Same person')).toBeDisabled();
  await expect(button(page, 'Accept suggestions for all 3')).toBeDisabled();
  await expect(page.getByRole('combobox').first()).toBeDisabled();
  expect(state.commands).toEqual([]);
  await inspect(page, 'readonly');
  await page.getByRole('tab', { name: 'Not matched' }).click();
  await expand(page);
  await expect(button(page, 'Link to…')).toBeDisabled();
  expect(state.clusterReads).toBe(0);
  await inspect(page, 'link-readonly');
  await page.getByRole('tab', { name: 'Grid rows' }).click();
  await expand(page);
  await expect(button(page, 'Search all people')).toBeDisabled();
  await expect(button(page, 'Drop')).toBeDisabled();
  expect(state.clusterReads).toBe(0);
  expect(state.commands).toEqual([]);
  await inspect(page, 'grid-readonly');
});

test('all four review screens and expanded editors reflow and localize', async ({
  page,
}) => {
  const state = await mockImports(page);
  state.reviews = reviews();
  state.runs = [preview(state.reviews)];
  await page.goto(appUrl(runPath + '/review'));
  await expect(
    page.getByRole('navigation', { name: 'Review sections' }).getByRole('link'),
  ).toHaveCount(4);
  await page.getByRole('link', { name: 'Structure 1' }).click();
  await expect(card(page, 'Voice parts')).toContainText('Conductor');
  for (const screen of ['people', 'structure', 'schedule', 'values']) {
    await page.goto(pseudoUrl(review + screen));
    await expect(page.locator('main article').first()).toBeAttached();
    await expand(page);
    if (screen === 'schedule') {
      await page.locator('main table button').click();
      await page.locator('main ol button').first().click();
    }
    await expectNoUnlocalizedText(page);
    await expectNoHorizontalScroll(page);
    await inspect(page, 'pseudo-' + screen);
    if (screen === 'people') {
      state.clusters = clusters(10);
      await page.getByRole('tab').nth(2).click();
      await expand(page);
      await page.locator('main article button[aria-expanded]').click();
      await expect(page.locator('main article')).toContainText(
        'Singer Example 1',
      );
      await expectNoUnlocalizedText(page);
      await inspect(page, 'pseudo-link');
    }
    // At the desktop breakpoint the shell sidebar still takes 15rem.
    // Enlarged text leaves only 11rem for the entire review screen.
    const viewport = page.viewportSize();
    if (viewport && viewport.width >= 1024) {
      await page.setViewportSize({ width: 1024, height: 800 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '200%';
      });
      await expectNoHorizontalScroll(page);
      await page.setViewportSize(viewport);
    }
  }
});
