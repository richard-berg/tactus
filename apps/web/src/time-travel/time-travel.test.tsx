import { createApiClient } from '@tactus/api-client';
import { FixedClock, Temporal } from '@tactus/clock';
import { ORG_A, ORG_B } from '@tactus/test-db/fixtures';
import { QueryClient } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { test, expect, vi } from 'vitest';
import { ClockContext } from '../app/context.ts';
import { createSignInState } from '../auth/session.ts';
import { requireOrg } from '../org/guards.ts';
import { OrgContext, orgQueryKey } from '../org/index.ts';
import { pickerInstant } from './AsOfPicker.tsx';
import { TimeTravelContext, useAsOfClock, useReadOnly } from './hooks.ts';
import {
  StaleTimeTravelResponse,
  timeTravelMiddleware,
  UnconfirmedTimeTravel,
} from './middleware.ts';
import { createTimeTravelState } from './state.ts';
import { TimeTravelAnnouncement } from './TimeTravelBanner.tsx';

const wall = new FixedClock(Temporal.Instant.from('2026-12-01T00:00:00Z'));
const past = Temporal.Instant.from('2026-10-23T23:00:00Z');
const stored = '2026-10-23 23:00:00.000000+00';
const zone = 'America/New_York';
const header = 'Tactus-As-Of';
const params = { path: { orgId: ORG_A } };
const path = '/api/v1/orgs/{orgId}/me';
const baseUrl = 'https://tactus.test';

function tab(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    getItem: (key) => entries.get(key) ?? null,
    setItem(key, value) {
      entries.set(key, value);
    },
    key: (index) => [...entries.keys()][index] ?? null,
    clear() {
      entries.clear();
    },
    removeItem(key) {
      entries.delete(key);
    },
  };
}

test('only canonical per-org selections persist, with microsecond precision; session teardown removes unopened orgs too', () => {
  const storage = tab();
  storage.setItem('other', 'source');
  const state = createTimeTravelState(storage);
  const listener = vi.fn();
  const unsubscribe = state.subscribe(listener);
  state.set(ORG_A, past.add({ nanoseconds: 999 }));
  expect(storage.getItem('tactus.asOf.' + ORG_A)).toBe(stored);
  expect(state.snapshot(ORG_B).asOf).toBeNull();
  unsubscribe();
  state.set(ORG_B, wall.now());
  expect(listener).toHaveBeenCalledOnce();
  const reloaded = createTimeTravelState(storage);
  expect(reloaded.snapshot(ORG_A).asOf?.equals(past)).toBe(true);
  expect(reloaded.snapshot(ORG_A).applied).toBeNull();
  reloaded.reset();
  expect(storage.length).toBe(1);
  expect(storage.getItem('other')).toBe('source');
  storage.setItem('tactus.asOf.' + ORG_A, 'invalid');
  expect(createTimeTravelState(storage).snapshot(ORG_A).asOf).toBeNull();
  expect(storage.getItem('tactus.asOf.' + ORG_A)).toBeNull();
});

test('blocked storage cannot break reads, in-memory selection, exit or sign-out', () => {
  const blocked = () => {
    throw new Error('Storage unavailable');
  };
  const storage: Storage = {
    getItem: blocked,
    setItem: blocked,
    removeItem: blocked,
    key: blocked,
    length: 1,
    clear: blocked,
  };
  const state = createTimeTravelState(storage);
  expect(state.snapshot(ORG_A).asOf).toBeNull();
  state.set(ORG_A, past);
  expect(state.snapshot(ORG_A).asOf?.equals(past)).toBe(true);
  state.clear(ORG_A);
  expect(state.snapshot(ORG_A).asOf).toBeNull();
  state.set(ORG_B, past);
  state.reset();
  expect(state.snapshot(ORG_B).asOf).toBeNull();
});

function setup(fetch: (request: Request) => Promise<Response>) {
  const state = createTimeTravelState(tab());
  const api = createApiClient({ baseUrl, fetch });
  api.use(timeTravelMiddleware(state));
  const initialVersion = state.snapshot(ORG_A).version;
  state.set(ORG_A, past);
  return { state, api, initialVersion };
}

test('only scoped GET and POST requests for this org receive an RFC 3339 header', async () => {
  const seen: (string | null)[] = [];
  const { api, state } = setup((request) => {
    const value = request.headers.get(header);
    seen.push(value);
    return Promise.resolve(
      Response.json({}, value ? { headers: { [header]: stored } } : {}),
    );
  });
  await api.GET(path, { params });
  expect(state.snapshot(ORG_A).applied?.equals(past)).toBe(true);
  const body = { address: 'probe@example.test' };
  await api.POST('/api/v1/orgs/{orgId}/mail-allowlist', { params, body });
  await api.GET('/api/v1/health');
  await api.GET('/api/v1/me/orgs');
  await api.POST('/api/v1/auth/email-code', {
    body: { email: 'probe@example.test' },
  });
  await api.GET(path, { params: { path: { orgId: ORG_B } } });
  // Replay carries its own instant, even if a caller supplied a conflicting header.
  await api.POST('/api/v1/orgs/{orgId}/replays', {
    params,
    body: {
      target: {
        kind: 'report_schedule',
        id: '01920000-0000-7000-8000-000000000136',
      },
      asOf: past.subtract({ hours: 1 }).toString(),
    },
    headers: { [header]: past.toString() },
  });
  expect(seen).toEqual([
    past.toString(),
    past.toString(),
    null,
    null,
    null,
    null,
    null,
  ]);
});

test.each([null, '2026-10-23 22:00:00.000000+00', 'bad'])(
  'reject a successful but unconfirmed body and record the latest echo %s',
  async (echo) => {
    let value: string | null = stored;
    const { api, state } = setup(() =>
      Promise.resolve(
        Response.json({}, value ? { headers: { [header]: value } } : {}),
      ),
    );
    await api.GET(path, { params });
    expect(state.snapshot(ORG_A).applied?.equals(past)).toBe(true);
    value = echo;
    await expect(api.GET(path, { params })).rejects.toBeInstanceOf(
      UnconfirmedTimeTravel,
    );
    expect(state.snapshot(ORG_A).mismatch).toBe(true);
    expect(state.snapshot(ORG_A).applied?.toString() ?? null).toBe(
      echo?.startsWith('2026') ? '2026-10-23T22:00:00Z' : null,
    );
  },
);

function problem(status: number, pointer: string) {
  return Response.json(
    {
      type:
        'https://jointactus.com/problems/' +
        (status === 403 ? 'forbidden' : 'validation-failed'),
      instance: 'urn:uuid:01920000-0000-7000-8000-000000000135',
      errors: [{ pointer }],
      status,
    },
    { status },
  );
}

test.each([
  [403, '', 'problem.forbidden'],
  [422, '/headers/tactus-as-of', 'problem.validation-failed'],
] as const)(
  'a header-bearing %s announces the refusal once and stays silent on dismissal',
  async (status, pointer, id) => {
    const { api, state, initialVersion } = setup(() =>
      Promise.resolve(problem(status, pointer)),
    );
    const announce = () =>
      renderToStaticMarkup(
        <IntlProvider locale="en">
          <TimeTravelAnnouncement
            initialVersion={initialVersion}
            selection={state.snapshot(ORG_A)}
          />
        </IntlProvider>,
      );
    expect(announce()).toContain('Time travel started.');
    await expect(api.GET(path, { params })).rejects.toBeInstanceOf(
      StaleTimeTravelResponse,
    );
    expect(state.snapshot(ORG_A).asOf).toBeNull();
    expect(state.snapshot(ORG_A).notice?.id).toBe(id);
    expect(announce()).toMatch(/aria-live="polite"[^>]*><\/div>/);
    state.dismiss(ORG_A);
    expect(announce()).toMatch(/aria-live="polite"[^>]*><\/div>/);
    const live = await api.GET(path, { params });
    expect(live.response.status).toBe(status);
    expect(state.snapshot(ORG_A).notice).toBeNull();

    state.set(ORG_A, past);
    expect(announce()).toContain('Time travel started.');
    state.clear(ORG_A);
    expect(announce()).toContain('Time travel ended.');
  },
);

test('validation elsewhere leaves the selection intact and the problem body readable', async () => {
  const { api, state } = setup(() =>
    Promise.resolve(problem(422, '/body/address')),
  );
  expect((await api.GET(path, { params })).error?.status).toBe(422);
  expect(state.snapshot(ORG_A).asOf?.equals(past)).toBe(true);
  expect(state.snapshot(ORG_A).notice).toBeNull();
});

test.each(['change', 'live', 'exit', 're-enter', 'session'])(
  'late responses cannot enter the cache or reset a newer selection after %s',
  async (transition) => {
    const reply = Promise.withResolvers<Response>();
    const { api, state } = setup(() => reply.promise);
    const client = new QueryClient();
    if (transition === 'live') state.clear(ORG_A);
    const key = orgQueryKey(ORG_A, 'test');
    const pending = client.query({
      queryKey: key,
      retry: false,
      queryFn: async () => (await api.GET(path, { params })).data,
    });
    if (transition === 'exit') state.clear(ORG_A);
    else if (transition === 'session') state.reset();
    else state.set(ORG_A, wall.now());
    if (transition === 're-enter') state.set(ORG_A, past);
    const latest = state.snapshot(ORG_A);
    reply.resolve(
      transition === 're-enter'
        ? problem(403, '')
        : Response.json(
            {},
            transition === 'live' ? {} : { headers: { [header]: stored } },
          ),
    );
    await expect(pending).rejects.toBeInstanceOf(StaleTimeTravelResponse);
    expect(client.getQueryData(key)).toBeUndefined();
    expect(state.snapshot(ORG_A)).toBe(latest);
  },
);

test.each([
  ['2026-03-08', '02:30', '2026-03-08T07:30:00Z'],
  ['2026-11-01', '01:30', '2026-11-01T05:30:00Z'],
  ['2026-10-23', '19:00', '2026-10-23T23:00:00Z'],
  ['1969-12-31', '19:00', '1970-01-01T00:00:00Z'],
  ['1969-12-31', '18:59', 'early'],
  ['2026-11-30', '19:00', '2026-12-01T00:00:00Z'],
  ['2026-11-30', '19:01', 'future'],
  ['2026-02-30', '19:00', 'invalid'],
])('New York picker %s %s resolves to %s', (date, time, result) => {
  expect(pickerInstant(date, time, zone, wall.now()).toString()).toBe(result);
});

test('an unchanged picker preserves sub-minute precision and the later offset of a repeated time', () => {
  const original = Temporal.Instant.from('2026-11-01T06:30:45.123456Z');
  expect(pickerInstant('2026-11-01', '01:30', zone, wall.now(), original)).toBe(
    original,
  );
  expect(
    pickerInstant('2026-11-01', '01:31', zone, wall.now(), original).toString(),
  ).toBe('2026-11-01T05:31:00Z');
  expect(pickerInstant('2026-11-01', '01:30', zone, past, original)).toBe(
    'future',
  );
});

test('the rendering clock and read-only hook follow the selected org while the injected wall clock stays live', () => {
  const state = createTimeTravelState(tab());
  function Probe() {
    return (
      <>
        {useAsOfClock().now().toString()} {String(useReadOnly())}
      </>
    );
  }
  const membership = {
    org: {
      id: ORG_A,
      name: 'Synthetic Alpha',
      slug: 'synthetic-alpha',
      locale: 'en-US',
      timeZone: zone,
      status: 'evaluation' as const,
    },
    orgPersonId: '01920000-0000-7000-8000-000000000143',
    displayName: 'Synthetic Admin',
    capabilities: [],
  };
  const render = () =>
    renderToStaticMarkup(
      <ClockContext value={wall}>
        <TimeTravelContext value={state}>
          <OrgContext value={{ membership, capabilities: new Set() }}>
            <Probe />
          </OrgContext>
        </TimeTravelContext>
      </ClockContext>,
    );
  state.set(ORG_B, past);
  expect(render()).toBe(wall.now().toString() + ' false');
  state.set(ORG_A, past);
  expect(render()).toBe(past.toString() + ' true');
  state.clear(ORG_A);
  expect(render()).toBe(wall.now().toString() + ' false');
});

test('exiting during the org guard cancels a restored selection and retries membership live', async () => {
  const storage = tab();
  storage.setItem('tactus.asOf.' + ORG_A, stored);
  const queryClient = new QueryClient();
  const timeTravel = createTimeTravelState(storage, (orgId) => {
    const filter = { queryKey: orgQueryKey(orgId) };
    void queryClient.cancelQueries(filter);
    queryClient.removeQueries(filter);
  });
  const org = { id: ORG_A, slug: 'synthetic-alpha' };
  const started = Promise.withResolvers<Request>();
  const delayed = Promise.withResolvers<Response>();
  const headers: (string | null)[] = [];
  const api = createApiClient({
    baseUrl,
    fetch: (request) => {
      if (request.url.endsWith('/me/orgs'))
        return Promise.resolve(Response.json({ items: [org] }));
      headers.push(request.headers.get(header));
      if (request.headers.has(header)) {
        started.resolve(request);
        return delayed.promise;
      }
      return Promise.resolve(
        Response.json({ org, displayName: 'Synthetic live' }),
      );
    },
  });
  api.use(timeTravelMiddleware(timeTravel));
  queryClient.setQueryData(['session'], {
    person: { id: '01920000-0000-7000-8000-000000000143' },
  });
  const guard = requireOrg({
    context: { api, timeTravel, queryClient, signIn: createSignInState() },
    params: { orgSlug: org.slug },
  });
  const historical = await started.promise;
  try {
    timeTravel.clear(ORG_A);
    expect(historical.signal.aborted).toBe(true);
    await expect(guard).resolves.toMatchObject({
      membership: { displayName: 'Synthetic live' },
    });
  } finally {
    delayed.resolve(
      Response.json(
        { org, displayName: 'Synthetic past' },
        { headers: { [header]: stored } },
      ),
    );
  }
  expect(headers).toEqual([past.toString(), null]);
  expect(storage.getItem('tactus.asOf.' + ORG_A)).toBeNull();
  expect(
    queryClient.getQueryData(orgQueryKey(ORG_A, 'membership')),
  ).toMatchObject({ displayName: 'Synthetic live' });
});
