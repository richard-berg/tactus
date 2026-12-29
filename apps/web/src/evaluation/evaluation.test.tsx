import { createApiClient } from '@tactus/api-client';
import { Temporal } from '@tactus/clock';
import { ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import {
  InfiniteQueryObserver,
  MutationObserver,
  onlineManager,
  QueryClient,
  QueryObserver,
} from '@tanstack/react-query';
import { type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { expect, test } from 'vitest';
import { OrgContext, orgQueryKey } from '../org/index.ts';
import { AccessDenied, membershipQuery } from '../org/queries.ts';
import { navItems, visibleNavItems } from '../shell/nav.ts';
import { timeTravelMiddleware } from '../time-travel/middleware.ts';
import { createTimeTravelState } from '../time-travel/state.ts';
import { Message } from './Mail.tsx';
import { ReplayResult, SubjectOptions } from './Replay.tsx';
import {
  allowlistMutation,
  allowlistQuery,
  captureQuery,
  outboxQuery,
  outboxSearch,
  replayMutation,
  subjectsQuery,
  targetsQuery,
  type Capture,
} from './queries.ts';

const id = '01920000-0000-7000-8000-000000000136';
const baseUrl = 'https://tactus.test';
const at = Temporal.Instant.from('2026-11-01T04:30:00Z');

function render(node: ReactNode) {
  const membership = {
    org: {
      id: ORG_A,
      name: 'Synthetic',
      slug: 'synthetic',
      locale: 'en-US',
      timeZone: 'America/New_York',
      status: 'evaluation',
    },
    orgPersonId: id,
    displayName: 'Synthetic Admin',
    capabilities: ['admin:read'],
  } as const;
  return renderToStaticMarkup(
    <IntlProvider locale="en">
      <OrgContext
        value={{
          membership: {
            ...membership,
            capabilities: [...membership.capabilities],
          },
          capabilities: new Set(membership.capabilities),
        }}
      >
        {node}
      </OrgContext>
    </IntlProvider>,
  );
}

test('captured addresses, subjects, headers, links and both body parts are inert text', () => {
  const capture: Capture = {
    orgId: ORG_A,
    id,
    origin: 'report',
    originId: null,
    subject: '<strong>Report</strong>',
    capturedAt: at.toString(),
    asOf: at.toString(),
    reason: 'replay',
    intendedRecipients: ['a@cantori.example'],
    replyTo: [],
    fromHeader: '<b>Sender</b>',
    headers: { 'X-Example': '<svg/>' },
    textBody: 'https://cantori.example/path',
    htmlBody:
      '<img src=https://tracker.example/p.gif><script>window.tracked=true</script>',
    idempotencyKey: null,
  };
  const html = render(<Message mail={capture} />);
  expect(html).toContain('Replay as of <time');
  expect(html).toContain('Nov 1, 2026, 12:30 AM');
  expect(html).toContain(
    '&lt;img src=https://tracker.example/p.gif&gt;&lt;script&gt;',
  );
  expect(html).toContain('&lt;strong&gt;Report');
  expect(html).toContain('&lt;svg/&gt;');
  expect(html).toContain('&lt;b&gt;Sender');
  expect(html).toContain('https://cantori.example/path');
  expect(html).not.toMatch(/<(?:a|img|script|strong|svg|b)\b|<details open/);
  expect(
    render(<Message mail={{ ...capture, htmlBody: null }} />),
  ).not.toContain('<details');
});

test('empty replay explains nonzero exclusions and omits zero counts', () => {
  const html = render(
    <ReplayResult
      close={() => undefined}
      result={{
        target: { id, kind: 'reminder_rule' },
        asOf: at.toString(),
        recipientCount: 0,
        capturedMailIds: [],
        outcome: 'nothing_to_send',
        suppressed: { leave: 2, cap: 0 },
        noAddress: 1,
      }}
    />,
  );
  expect(html).toContain('Nothing would have been sent.');
  expect(html).toContain('2 recipients were on leave.');
  expect(html).toContain('1 recipient had no email address.');
  expect(html).not.toMatch(/reminder limit|Show them/);
});

test('URL filters accept only the public enums and UUIDs, and separate cache entries by tenant', () => {
  const valid = { origin: 'report', reason: 'replay', originId: id };
  const filters = outboxSearch({ ...valid, limit: 1, cursor: 'x' });
  expect(filters).toEqual(valid);
  expect(
    outboxSearch({ origin: 'bad', reason: ['replay'], originId: 'not-an-id' }),
  ).toEqual({});
  const api = createApiClient({ baseUrl });
  for (const org of [ORG_A, ORG_B]) {
    expect(outboxQuery(api, org, filters).queryKey).toEqual([
      'org',
      org,
      'evaluation',
      'outbox',
      valid,
    ]);
  }
});

test('a missing capture and a denied capture take different routes', async () => {
  const request = (status: number) =>
    new QueryClient().query(
      captureQuery(
        createApiClient({
          baseUrl,
          fetch: () => Promise.resolve(Response.json({}, { status })),
        }),
        ORG_A,
        id,
      ),
    );
  await expect(request(403)).rejects.toBeInstanceOf(AccessDenied);
  await expect(request(404)).resolves.toBeNull();
});

test('a removal finishing after unmount replaces a remounted allowlist’s pending first read', async () => {
  const client = new QueryClient();
  const held = Promise.withResolvers<Response>();
  const removed = Promise.withResolvers<Response>();
  const reads: Request[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      if (request.method === 'DELETE') return removed.promise;
      reads.push(request);
      if (reads.length === 1) return held.promise;
      return Promise.resolve(Response.json({ items: [] }));
    },
  });
  const change = new MutationObserver(
    client,
    allowlistMutation(api, ORG_A, client),
  );
  const pending = change.mutate({ mailAllowlistEntryId: id });
  change.reset();
  const list = new QueryObserver(client, allowlistQuery(api, ORG_A));
  const unsubscribe = list.subscribe(() => undefined);
  try {
    expect(reads).toHaveLength(1);
    removed.resolve(new Response(null, { status: 204 }));
    await pending;
    expect(reads[0]?.signal.aborted).toBe(true);
    expect(reads).toHaveLength(2);
    expect(list.getCurrentResult().data).toEqual([]);
  } finally {
    held.resolve(Response.json({ items: [{ id }] }));
    unsubscribe();
    client.clear();
  }
});

test('a forbidden removal drops only that org’s mail and capabilities before rechecking membership', async () => {
  const client = new QueryClient();
  const access = orgQueryKey(ORG_A, 'membership');
  const entries = orgQueryKey(ORG_A, 'evaluation', 'allowlist');
  const other = orgQueryKey(ORG_B, 'evaluation', 'allowlist');
  client.setQueryData(access, { capabilities: ['admin:read', 'admin:write'] });
  client.setQueryData(entries, [id]);
  client.setQueryData(other, [id]);
  const checks: unknown[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      if (request.method === 'DELETE')
        return Promise.resolve(Response.json({}, { status: 403 }));
      checks.push(client.getQueryData(access), client.getQueryData(entries));
      return Promise.resolve(
        Response.json({ org: { id: ORG_A }, capabilities: [] }),
      );
    },
  });
  const observer = new QueryObserver(client, membershipQuery(api, ORG_A));
  const unsubscribe = observer.subscribe(() => undefined);
  try {
    const change = new MutationObserver(
      client,
      allowlistMutation(api, ORG_A, client),
    );
    await expect(
      change.mutate({ mailAllowlistEntryId: id }),
    ).rejects.toBeInstanceOf(AccessDenied);
    expect(checks).toEqual([undefined, undefined]);
    expect(client.getQueryData(access)).toMatchObject({ capabilities: [] });
    expect(client.getQueryData(other)).toEqual([id]);
  } finally {
    unsubscribe();
  }
});

test.each([404, 503, 200])(
  'a replay 404 keeps mail only if membership confirms access (membership returned %i)',
  async (status) => {
    const client = new QueryClient();
    const membership = {
      org: { id: ORG_A },
      capabilities: ['admin:read', 'admin:write'],
    };
    const missing = {
      type: 'https://jointactus.com/problems/not-found',
      instance: 'urn:uuid:' + id,
      status: 404,
    };
    const checks: string[] = [];
    const api = createApiClient({
      baseUrl,
      fetch: (request) => {
        if (request.method === 'POST')
          return Promise.resolve(Response.json(missing, { status: 404 }));
        checks.push(request.url);
        return Promise.resolve(
          Response.json(status === 200 ? membership : {}, { status }),
        );
      },
    });
    const mail = orgQueryKey(ORG_A, 'evaluation', 'message', id);
    client.setQueryData(mail, { id });
    client.setQueryData(orgQueryKey(ORG_A, 'membership'), membership);
    const observer = new QueryObserver(client, membershipQuery(api, ORG_A));
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const run = new MutationObserver(
        client,
        replayMutation(api, ORG_A, client),
      );
      await expect(
        run.mutate({
          target: { kind: 'reminder_rule', id },
          asOf: at.toString(),
        }),
      ).rejects.toMatchObject({ problem: missing });
      expect(checks).toEqual([baseUrl + '/api/v1/orgs/' + ORG_A + '/me']);
      expect(client.getQueryData(mail)).toEqual(
        status === 200 ? { id } : undefined,
      );
      if (status === 404) expect(observer.getCurrentResult().data).toBeNull();
      if (status === 503)
        expect(observer.getCurrentResult().isError).toBe(true);
    } finally {
      unsubscribe();
      client.clear();
    }
  },
);

test.each([true, false])(
  'a successful replay replaces the pending filtered outbox read (browser online: %s)',
  async (online) => {
    const client = new QueryClient();
    const held = Promise.withResolvers<Response>();
    const reads: Request[] = [];
    const api = createApiClient({
      baseUrl,
      fetch: (request) => {
        if (request.method === 'POST')
          return Promise.resolve(Response.json({ capturedMailIds: [id] }));
        reads.push(request);
        if (reads.length === 1) return held.promise;
        return Promise.resolve(
          Response.json({ items: [{ id }], nextCursor: null }),
        );
      },
    });
    const list = new InfiniteQueryObserver(
      client,
      outboxQuery(api, ORG_A, { reason: 'replay', originId: id }),
    );
    const unsubscribe = list.subscribe(() => undefined);
    const previous = onlineManager.isOnline();
    try {
      expect(reads).toHaveLength(1);
      onlineManager.setOnline(online);
      const run = new MutationObserver(
        client,
        replayMutation(api, ORG_A, client),
      );
      await run.mutate({
        target: { kind: 'reminder_rule', id },
        asOf: at.toString(),
      });
      expect(reads[0]?.signal.aborted).toBe(true);
      expect(reads).toHaveLength(2);
      expect(reads[1]?.url).toBe(reads[0]?.url);
      expect(list.getCurrentResult().data?.pages[0]?.items).toEqual([{ id }]);
    } finally {
      held.resolve(Response.json({ items: [], nextCursor: null }));
      unsubscribe();
      client.clear();
      onlineManager.setOnline(previous);
    }
  },
);

test('an offline replay cannot run on reconnect after the tab exits time travel', async () => {
  const client = new QueryClient();
  const state = createTimeTravelState(null);
  state.set(ORG_A, at);
  const attempts: boolean[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: () => {
      attempts.push(onlineManager.isOnline());
      return Promise.reject(new TypeError('Offline'));
    },
  });
  api.use(timeTravelMiddleware(state));
  const run = new MutationObserver(client, replayMutation(api, ORG_A, client));
  const online = onlineManager.isOnline();
  client.mount();
  try {
    onlineManager.setOnline(false);
    await expect(
      run.mutate({
        target: { kind: 'reminder_rule', id },
        asOf: at.toString(),
      }),
    ).rejects.toThrow('Offline');
    run.reset();
    state.clear(ORG_A);
    onlineManager.setOnline(true);
    await client.resumePausedMutations();
    expect(attempts).toEqual([false]);
  } finally {
    client.unmount();
    onlineManager.setOnline(online);
  }
});

test('the event picker centers a 400 day window on the replay and follows cursors in both pickers', async () => {
  const seen: URL[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      const url = new URL(request.url);
      seen.push(url);
      const next = url.searchParams.has('cursor');
      const startsAt = next ? '2026-10-25T04:30:00Z' : at.toString();
      return Promise.resolve(
        Response.json({
          items: [
            { id: next ? ORG_A : ORG_B, title: 'Test', name: 'Test', startsAt },
          ],
          nextCursor: next ? null : 'next',
          asOf: at.toString(),
        }),
      );
    },
  });
  const client = new QueryClient();
  const events = await client.query(subjectsQuery(api, ORG_A, 'event', at));
  expect(events.map((item) => item.id)).toEqual([ORG_A, ORG_B]);
  const from = '2026-04-15T04:30:00Z';
  const to = '2027-05-20T04:30:00Z';
  expect(
    await client.query(subjectsQuery(api, ORG_A, 'production', at)),
  ).toHaveLength(2);
  expect(seen.map((url) => Object.fromEntries(url.searchParams))).toEqual([
    { from, to },
    { from, to, cursor: 'next' },
    {},
    { cursor: 'next' },
  ]);
  expect(seen.map((url) => url.pathname.split('/').at(-1))).toEqual([
    'events',
    'events',
    'productions',
    'productions',
  ]);
});

test('event choices preserve inclusive London all-day dates but show timed starts in New York', async () => {
  const london = {
    timeZone: 'Europe/London',
    startsAt: '2026-11-07T00:00:00Z',
    allDay: true,
    startDate: '2026-11-07',
    endDate: '2026-11-08',
  };
  const api = createApiClient({
    baseUrl,
    fetch: () =>
      Promise.resolve(
        Response.json({
          items: [
            { ...london, id, title: 'Choir weekend' },
            { ...london, id: ORG_A, title: 'Retreat', endDate: '2026-11-07' },
            {
              ...london,
              id: ORG_B,
              title: 'Midnight rehearsal',
              allDay: false,
              startDate: null,
              endDate: null,
            },
          ],
          nextCursor: null,
          asOf: at.toString(),
        }),
      ),
  });
  const items = await new QueryClient().query(
    subjectsQuery(api, ORG_A, 'event', at),
  );
  const html = render(
    <select>
      <SubjectOptions type="event" items={items} />
    </select>,
  );
  expect(html).toContain(
    '>Choir weekend · Nov 7, 2026 – Nov 8, 2026 · All day</option>',
  );
  expect(html).toContain('>Retreat · Nov 7, 2026 · All day</option>');
  expect(html).toContain('>Midnight rehearsal · Nov 6, 2026, 7:00 PM</option>');
});

test('production labels use the org date across seasons and distinguish identical or missing starts across pages', async () => {
  const name = 'Winter Concert';
  const page = (next: boolean) => {
    const year = next ? '2026' : '2025';
    return [
      {
        id: year + '0000-0000-7000-8000-000000000001',
        name,
        span: { from: year + '-12-11T01:00:00Z' },
      },
      {
        id: '01920000-0000-7000-8000-00000000' + year,
        name,
        span: { from: next ? '2026-11-01T06:30:00Z' : '2026-11-01T05:30:00Z' },
      },
      { id: year + '0000-0000-7000-8000-000000000002', name, span: null },
    ];
  };
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      const next = new URL(request.url).searchParams.has('cursor');
      return Promise.resolve(
        Response.json({
          items: page(next),
          nextCursor: next ? null : 'next',
          asOf: at.toString(),
        }),
      );
    },
  });
  const items = await new QueryClient().query(
    subjectsQuery(api, ORG_A, 'production', at),
  );
  const html = render(
    <select>
      <SubjectOptions type="production" items={items} />
    </select>,
  );
  for (const year of ['2025', '2026']) {
    expect(html).toContain('>Dec 10, ' + year + ' · Winter Concert</option>');
    expect(html).toContain(
      '>0000' + year + ' · Nov 1, 2026 · Winter Concert</option>',
    );
    const undated = year + '0000-0000-7000-8000-000000000002';
    expect(html).toContain('>' + undated + ' · Winter Concert</option>');
    expect(html).toContain('value="' + undated + '"');
  }
});

test('reminder subjects follow the trigger and inactive rules remain available', async () => {
  const api = createApiClient({
    baseUrl,
    fetch: () =>
      Promise.resolve(
        Response.json({
          items: [
            'event_relative',
            'production_start_relative',
            'recurring',
          ].map((kind) => ({
            id,
            name: kind,
            active: false,
            trigger: { kind },
          })),
        }),
      ),
  });
  const rules = await new QueryClient().query(
    targetsQuery(api, ORG_A, 'reminder_rule'),
  );
  expect(rules.map((item) => item.subject)).toEqual([
    'event',
    'production',
    null,
  ]);
  expect(rules.every((item) => !item.active)).toBe(true);
});

test('every evaluation destination requires admin read access', () => {
  const entries = navItems.filter((item) =>
    item.to.includes('/admin/evaluation/'),
  );
  expect(entries).toHaveLength(3);
  expect(
    entries.every(
      (item) => item.group === 'admin' && item.requires === 'admin:read',
    ),
  ).toBe(true);
  expect(visibleNavItems(entries, () => false)).toEqual([]);
});
