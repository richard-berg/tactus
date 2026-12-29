import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import {
  orgQueryKey,
  useOrg,
  useCan,
  useOrgCapabilities,
  useOrgMembership,
} from './index.ts';
import { isForbidden } from './queries.ts';

test('each hook refuses use outside an organization', () => {
  for (const hook of [
    useOrg,
    useOrgMembership,
    useOrgCapabilities,
    function useAdmin() {
      return useCan('admin:write');
    },
  ]) {
    function Probe() {
      hook();
      return null;
    }
    expect(() => renderToStaticMarkup(<Probe />)).toThrow(
      'Outside organization layout',
    );
  }
});

test('query keys prefix every part with the tenant ID', () => {
  expect(orgQueryKey('a', 'people', { limit: 2 })).toEqual([
    'org',
    'a',
    'people',
    { limit: 2 },
  ]);
  expect(orgQueryKey('a')).not.toEqual(orgQueryKey('b'));
});

test('forbidden is recognized by problem type, including wrapped query errors', () => {
  const problem = {
    type: 'https://jointactus.com/problems/forbidden',
    instance: 'urn:uuid:01920000-0000-7000-8000-000000000072',
  };
  expect(isForbidden(problem)).toBe(true);
  expect(isForbidden(Object.assign(new Error(), { problem }))).toBe(true);
  expect(
    isForbidden({
      ...problem,
      type: 'https://jointactus.com/problems/not-found',
    }),
  ).toBe(false);
});
