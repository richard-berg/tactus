import type { MappingReviewItem } from '@tactus/commands';
import { createRng } from '@tactus/synthetic';
import { expect, test } from 'vitest';
import { ImportError, type StoredDecision } from '../framework/index.ts';
import {
  identityKey,
  matchPeople,
  normalizeEmail,
  normalizeName,
  PersonCandidate,
} from './index.ts';
import { link } from './model.ts';
import { candidate, population } from './testing.ts';

const email = 'ada@example.test';
const account = candidate('a', { exclusiveGroup: 'cg', emails: [email] });
const board = candidate('b', {
  exclusiveGroup: 'board',
  emails: [email.toUpperCase()],
  precedence: 2,
});

function match(
  candidates: PersonCandidate[],
  decisions: StoredDecision[] = [],
  existing = new Map<string, string>(),
) {
  return matchPeople({ candidates, decisions, existing });
}

function answer(
  items: MappingReviewItem[],
  kind: string,
  value: StoredDecision['value'],
): StoredDecision {
  const item = items.find((i) => i.kind === kind);
  if (!item) throw new Error('Missing test proposal');
  return {
    kind,
    subjectKey: item.subjectKey,
    fingerprint: item.fingerprint,
    value,
  };
}

test('normalizes only plausible email addresses and preserves provider-specific spelling', () => {
  expect(normalizeEmail(' Ada.Example@EXAMPLE.test ')).toBe(
    'ada.example@example.test',
  );
  expect(normalizeEmail('Ａda@example.test')).toBe(email);
  expect(normalizeEmail('a.b+c@gmail.com')).not.toBe(
    normalizeEmail('ab@gmail.com'),
  );
  for (const invalid of ['a@@b.c', 'ab.c', 'a@b', 'a @b.c', 'a@b..c'])
    expect(normalizeEmail(invalid)).toBeNull();
});

test('Unicode matching evidence survives even when a spelling cannot be a profile address', () => {
  const raw = 'Ａda@example.test';
  const alternate = 'backup@example.test';
  const first = { ...account, emails: [alternate, email] };
  const result = match([first, { ...board, emails: [raw] }]);
  expect(result.items).toMatchObject([
    {
      kind: 'identity.email_match',
      proposal: { right: { emails: [raw] } },
      fingerprint: match([first, board]).items[0]?.fingerprint,
    },
  ]);
  // Only the account provides a valid spelling, after its first address.
  expect(result.clusters).toMatchObject([{ emails: [alternate, email] }]);
  expect(match([{ ...board, emails: [raw] }]).clusters[0]?.emails).toEqual([]);
});

test('normalizes accents, punctuation and titles and keeps a separate partial name', () => {
  for (const name of [
    'José Núñez-García',
    'jose nunez garcia',
    'Dr. Jose Nunez Garcia Jr.',
  ]) {
    expect(normalizeName(name)).toEqual({
      full: 'jose nunez garcia',
      partial: 'jose garcia',
    });
  }
  expect(normalizeName('Ada Q. Example')).toEqual({
    full: 'ada q example',
    partial: 'ada example',
  });
  expect(normalizeName('Ada Example')?.partial).toBe('ada example');
  expect(normalizeName('---')).toBeNull();
});

test('safe email matches are visible, default to same and respect a saved split even through a bridge', () => {
  const result = match([account, board]);
  expect(result.clusters).toMatchObject([
    { primaryKey: board.key, emails: [email] },
  ]);
  expect(result.items).toMatchObject([
    { kind: 'identity.email_match', status: 'defaulted', defaultValue: 'same' },
  ]);
  const split = answer(result.items, 'identity.email_match', 'different');
  for (const extra of [[], [candidate('bridge', { emails: [email] })]]) {
    const replay = match([account, board, ...extra], [split]);
    expect(replay.clusters).toHaveLength(2);
    expect(replay.clusterOf(account.key)).not.toBe(replay.clusterOf(board.key));
  }
});

test('invariant 54 (NEW-55-1): two accounts with one family address stay separate', () => {
  const other = candidate('other', { exclusiveGroup: 'cg', emails: [email] });
  const result = match([account, other]);
  expect(result.clusters).toHaveLength(2);
  expect(result.items).toContainEqual(
    expect.objectContaining({
      kind: 'identity.shared_email',
      defaultValue: 'different',
      status: 'defaulted',
    }),
  );
});

test('ten season boards repeat a singer without requiring review', () => {
  const records = Array.from({ length: 10 }, (_, i) =>
    candidate(String(i), {
      exclusiveGroup: String(i),
      continuityGroup: 'roster',
      emails: i % 2 ? [email] : [],
    }),
  );
  const result = match(records);
  expect(result.clusters).toHaveLength(1);
  expect(result.items).toEqual([]);
});

test.each([
  ['Ada Example', [], 'name', 'same'],
  ['Ada Q. Example', [], 'partial_name', 'different'],
  [
    'Ada Example',
    ['different@example.test'],
    'name_email_mismatch',
    'different',
  ],
] as const)(
  'a %s match with %j proposes %s',
  (displayName, emails, reason, defaultValue) => {
    const records = [
      account,
      candidate('x', { displayName, emails: [...emails] }),
    ];
    const { items } = match(records);
    expect(items.find((i) => i.kind === 'identity.link')).toMatchObject({
      proposal: { reason },
      defaultValue,
      blocking: true,
      status: 'pending',
    });
    const accepted = match(records, [answer(items, 'identity.link', 'same')]);
    expect(accepted.clusters).toHaveLength(1);
    expect(accepted.items.filter((item) => item.status === 'pending')).toEqual(
      [],
    );
  },
);

test('invariant 54 (NEW-55-1): an indirect conflict requires a partition of exactly the member keys', () => {
  const other = candidate('c', { exclusiveGroup: 'cg' });
  const rows = [{ ...account, displayName: 'Unrelated Name' }, board, other];
  const result = match(rows);
  expect(
    result.items.filter((i) => i.kind === 'identity.partition'),
  ).toMatchObject([
    {
      blocking: true,
      status: 'pending',
      defaultValue: [[account.key, board.key], [other.key]],
    },
  ]);
  const replay = match(rows, [
    answer(result.items, 'identity.partition', [
      [account.key],
      [board.key, other.key],
    ]),
  ]);
  expect(replay.clusterOf(board.key)).toBe(replay.clusterOf(other.key));
  for (const invalid of [
    [[account.key]],
    [[account.key, board.key, board.key]],
    [[account.key, board.key, candidate('x').key]],
  ]) {
    expect(() =>
      match(rows, [answer(result.items, 'identity.partition', invalid)]),
    ).toThrow(ImportError);
  }
});

test('unmatched records default to create, can be skipped and cannot repeat a key', () => {
  const { items } = match([account]);
  expect(items).toMatchObject([
    { kind: 'identity.unmatched', defaultValue: 'create', status: 'defaulted' },
  ]);
  expect(
    match([account], [answer(items, 'identity.unmatched', 'skip')]).clusterOf(
      account.key,
    )?.skipped,
  ).toBe(true);
  expect(() => match([account, account])).toThrow(ImportError);
});

test('external references win over precedence and different entities need explicit review', () => {
  const existing = new Map([[identityKey(account.key), 'anchor']]);
  expect(match([account, board], [], existing).clusters).toMatchObject([
    { primaryKey: account.key, existingEntityId: 'anchor' },
  ]);
  existing.set(identityKey(board.key), 'anchor');
  expect(
    match(
      [account, { ...board, displayName: 'Other', emails: [] }],
      [],
      existing,
    ).clusters,
  ).toHaveLength(1);
  existing.set(identityKey(board.key), 'other');
  for (const emails of [[], [email]]) {
    const result = match([account, { ...board, emails }], [], existing);
    expect(result.clusters).toHaveLength(2);
    expect(result.items).toMatchObject([
      {
        kind: 'identity.link',
        proposal: { reason: 'existing_entities' },
        blocking: true,
        defaultValue: 'different',
      },
    ]);
  }
});

test('a saved merge of distinct retained people reopens with separate profiles', () => {
  const existing = new Map([
    [identityKey(account.key), 'first'],
    [identityKey(board.key), 'second'],
  ]);
  const records = [account, board];
  const original = match(records, [], existing);
  const legacy = answer(original.items, 'identity.link', 'same');
  const replay = match(records, [legacy], existing);
  expect(replay.items).toMatchObject([
    {
      kind: 'identity.link',
      proposal: { reason: 'existing_entities' },
      status: 'pending',
      blocking: true,
      defaultValue: 'different',
    },
  ]);
  expect(replay.clusters).toEqual(original.clusters);
});

test('replay survives additions, spelling normalization and unrelated changes', () => {
  const records = [candidate('a'), candidate('b'), candidate('c')];
  const decisions = match(records)
    .items.filter((i) => i.kind === 'identity.link')
    .map((i) => ({ ...i, value: 'different' }));
  const replay = (people: PersonCandidate[]) => match(people, decisions);
  const pending = (people: PersonCandidate[]) =>
    replay(people).items.filter((i) => i.status === 'pending');
  expect(JSON.stringify(replay(records))).toBe(
    JSON.stringify(replay([...records].reverse())),
  );
  expect(pending(records)).toHaveLength(0);
  expect(pending([...records, candidate('d')])).toHaveLength(3);
  for (const changed of [
    { emails: [email] },
    { displayName: 'Ada Q. Example' },
  ]) {
    expect(
      pending([candidate('a', changed), ...records.slice(1)]),
    ).toHaveLength(2);
  }
  expect(
    pending([
      candidate('a', { displayName: 'Dr. Áda Example' }),
      ...records.slice(1),
    ]),
  ).toHaveLength(0);
});

test('only display name, emails and the source label enter a preview', () => {
  const privateName = { ...account, givenName: 'Unrelated field' };
  const result = match([privateName, candidate('b')]);
  expect(JSON.stringify(result.items)).not.toContain('Unrelated field');
  const side = { displayName: 'Ada', emails: [], context: 'Synthetic' };
  expect(
    link.proposal.safeParse({
      left: { ...side, phone: 'Hidden' },
      right: side,
      reason: 'name',
    }).success,
  ).toBe(false);
  expect(
    PersonCandidate.safeParse({ ...account, phone: 'Hidden' }).success,
  ).toBe(false);
});

test('200 shuffles of 300 candidates produce byte-identical reviews and clusters', () => {
  const rows = population(100);
  const expected = JSON.stringify(match(rows));
  const rng = createRng('shuffle');
  for (let i = 0; i < 200; i++) {
    expect(JSON.stringify(match(rng.sample(rows, rows.length)))).toBe(expected);
  }
});

test('3,000 records with typos and shared family addresses match in under two seconds', () => {
  const rows = population(1000);
  const start = performance.now();
  const result = match(rows);
  expect(performance.now() - start).toBeLessThan(2000);
  expect(result.clusters).toHaveLength(1000);
  expect(result.items.filter((item) => item.status === 'pending')).toEqual([]);
});

test('personal external keys stay out of directory sorting and large subjects fit the review index', () => {
  const ordinary = match([candidate('private-record')]);
  expect(ordinary.items[0]?.subjectKey).toContain('private-record');
  expect(ordinary.items[0]?.sortKey).not.toContain('private-record');
  const large = match([candidate('語'.repeat(512))]);
  expect(large.items[0]?.subjectKey).toMatch(/^[0-9a-f]{64}$/);
});

test('old email matches cannot bridge existing entities and a later conflict split survives new bridges', () => {
  const x = 'x@example.test';
  const y = 'y@example.test';
  const a = candidate('a', { displayName: 'An Anchor', emails: [x] });
  const b = candidate('b', { displayName: 'A Bridge', emails: [x, y] });
  const c = candidate('c', { displayName: 'Other Anchor', emails: [y] });
  const rows = [a, b, c];
  const decisions = match(rows).items.map((item) => ({
    ...item,
    value: 'same',
  }));
  const refs = new Map([
    [identityKey(a.key), 'first'],
    [identityKey(c.key), 'second'],
  ]);
  const result = match(rows, decisions, refs);
  expect(result.clusters).toHaveLength(2);
  expect(result.items.find((i) => i.kind === 'identity.link')).toMatchObject({
    proposal: { reason: 'existing_entities' },
    defaultValue: 'different',
    status: 'pending',
    blocking: true,
  });
  const split = answer(result.items, 'identity.link', 'different');
  const extra = candidate('0', { displayName: 'New Link', emails: [y] });
  const replay = match([...rows, extra], [...decisions, split], refs);
  expect(replay.clusterOf(b.key)).not.toBe(replay.clusterOf(c.key));
  expect(
    replay.items.find((i) => i.subjectKey === split.subjectKey),
  ).toMatchObject({ status: 'decided' });
});

test('tentative and formerly accepted name links check anchors at every union', () => {
  const a = candidate('a');
  const b = candidate('b');
  const c = candidate('c');
  const rows = [a, b, c];
  const refs = new Map([
    [identityKey(a.key), 'first'],
    [identityKey(c.key), 'second'],
  ]);
  const saved = match(rows).items.map((item) => ({ ...item, value: 'same' }));
  for (const decisions of [[], saved]) {
    const result = match(rows, decisions, refs);
    expect(result.clusterOf(a.key)).not.toBe(result.clusterOf(c.key));
    expect(
      result.items.filter(
        (i) => i.kind === 'identity.link' && i.status === 'pending',
      ),
    ).toContainEqual(
      expect.objectContaining({
        proposal: {
          left: { displayName: a.displayName, emails: [], context: a.context },
          right: { displayName: c.displayName, emails: [], context: c.context },
          reason: 'existing_entities',
        },
      }),
    );
  }
});

test('continuity never joins exclusive same-board records with a shared address', () => {
  const records = ['a', 'b'].map((id) =>
    candidate(id, {
      emails: [email],
      continuityGroup: 'roster',
      exclusiveGroup: 'season',
    }),
  );
  const result = match(records);
  expect(result.clusters).toHaveLength(2);
  expect(
    result.items.filter((i) => i.kind === 'identity.shared_email'),
  ).toHaveLength(1);
  expect(result.items.filter((i) => i.blocking)).toEqual([]);
});

test('a partition keeps both original board attachments when a fifth record bridges accounts', () => {
  const x = 'x@example.test';
  const y = 'y@example.test';
  const a = candidate('a', {
    displayName: 'A',
    exclusiveGroup: 'cg',
    emails: [x],
  });
  const b = candidate('b', {
    displayName: 'B',
    exclusiveGroup: 'first',
    emails: [x],
  });
  const c = candidate('c', {
    displayName: 'C',
    exclusiveGroup: 'cg',
    emails: [y],
  });
  const d = candidate('d', {
    displayName: 'D',
    exclusiveGroup: 'second',
    emails: [y],
  });
  const e = candidate('e', { displayName: 'E', emails: [x, y] });
  const result = match([a, b, c, d, e]);
  expect(
    result.items.find((i) => i.kind === 'identity.partition'),
  ).toMatchObject({
    status: 'pending',
    defaultValue: [
      [a.key, b.key, e.key],
      [c.key, d.key],
    ],
  });
});
