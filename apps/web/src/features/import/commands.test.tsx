// @vitest-environment jsdom
import { createApiClient } from '@tactus/api-client';
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { createRef, useImperativeHandle } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { ApiContext } from '../../app/context.ts';
import { OrgContext } from '../../org/index.ts';
import {
  membershipQuery,
  orgQueryKey,
  type OrgMembership,
} from '../../org/queries.ts';
import { TimeTravelContext } from '../../time-travel/hooks.ts';
import { createTimeTravelState } from '../../time-travel/state.ts';
import { useImportCommand } from './commands.ts';

// The fixture barrel pulls Node-only migration paths into jsdom.
const ORG_A = '01920000-0000-7000-8000-00000000000a';
const ORG_B = '01920000-0000-7000-8000-00000000000b';
const membership: OrgMembership = {
  org: {
    id: ORG_A,
    slug: 'example-choir',
    name: 'Example Choir',
    status: 'evaluation',
    locale: 'en',
    timeZone: 'UTC',
  },
  capabilities: ['admin:write'],
  orgPersonId: '01920000-0000-7000-8000-000000005708',
  displayName: 'Example Person',
};

test.each([
  { status: 403, check: 200, admin: false, keep: false },
  { status: 403, check: 200, admin: true, keep: false, leave: true },
  { status: 404, check: 200, admin: false, keep: false },
  { status: 404, check: 404, admin: false, keep: false },
  { status: 404, check: 503, admin: false, keep: false },
  { status: 404, check: 200, admin: true, keep: true },
])(
  'a denied import ($status) keeps cached data only with confirmed access (membership $check, admin $admin)',
  async ({ status, check, admin, keep, leave }) => {
    const client = new QueryClient();
    const key = orgQueryKey(ORG_A, 'import', 'runs');
    const other = orgQueryKey(ORG_B, 'import', 'runs');
    const calls: string[] = [];
    const api = createApiClient({
      baseUrl: 'http://tactus.test',
      fetch: (request) => {
        calls.push(request.method + ' ' + new URL(request.url).pathname);
        return Promise.resolve(
          Response.json(
            {
              ...membership,
              capabilities: admin ? ['admin:write'] : ['admin:read'],
            },
            { status: check },
          ),
        );
      },
    });
    const access = membershipQuery(api, ORG_A);
    client.setQueryData(access.queryKey, membership);
    client.setQueryData(key, []);
    client.setQueryData(other, []);
    const observer = new QueryObserver(client, access);
    const unsubscribe = observer.subscribe(() => undefined);
    const command = createRef<ReturnType<typeof useImportCommand>>();
    function Editor() {
      const state = useImportCommand();
      useImperativeHandle(command, () => state);
      return null;
    }
    const app = createRoot(document.createElement('div'));
    try {
      flushSync(() => {
        app.render(
          <QueryClientProvider client={client}>
            <ApiContext value={api}>
              <OrgContext
                value={{
                  membership,
                  capabilities: new Set(membership.capabilities),
                }}
              >
                <TimeTravelContext value={createTimeTravelState(null)}>
                  <Editor />
                </TimeTravelContext>
              </OrgContext>
            </ApiContext>
          </QueryClientProvider>,
        );
      });
      const success = vi.fn();
      const onMissing = vi.fn(() => Promise.resolve());
      if (!command.current) throw new Error('Missing command');
      const pending = command.current.submit(
        () =>
          Promise.resolve({
            response: Response.json({}, { status }),
            onMissing,
          }),
        success,
      );
      // The editor can close while the organization shell stays mounted.
      if (leave) {
        flushSync(() => {
          app.render(null);
        });
      }
      await pending;
      expect(success).not.toHaveBeenCalled();
      expect(onMissing).toHaveBeenCalledTimes(keep ? 1 : 0);
      expect(calls).toEqual(['GET /api/v1/orgs/' + ORG_A + '/me']);
      expect(client.getQueryData(key)).toEqual(keep ? [] : undefined);
      expect(client.getQueryData(other)).toEqual([]);
    } finally {
      app.unmount();
      unsubscribe();
      client.clear();
    }
  },
);
