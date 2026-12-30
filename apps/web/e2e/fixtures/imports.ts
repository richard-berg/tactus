import type { Page } from '@playwright/test';
import type { components, paths, Problem } from '@tactus/api-client';
import { ORG_A } from '@tactus/test-db/fixtures';
import { expect } from '../fixtures.ts';

type Schemas = components['schemas'];
type Source = Schemas['ImportSource'];
type Run = Schemas['ImportRun'] & { requiresWipe: boolean };
type Connectors =
  paths['/api/v1/orgs/{orgId}/imports/connectors']['get']['responses'][200]['content']['application/json'];
type CredentialsRequest =
  paths['/api/v1/orgs/{orgId}/imports/sources/{sourceId}/credentials']['put']['requestBody']['content']['application/json'];
type UpdateSource =
  paths['/api/v1/orgs/{orgId}/imports/sources/{sourceId}']['patch']['requestBody']['content']['application/json'];
type Runs =
  paths['/api/v1/orgs/{orgId}/imports/runs']['get']['responses'][200]['content']['application/json'];
type StartRun =
  paths['/api/v1/orgs/{orgId}/imports/runs']['post']['requestBody']['content']['application/json'];

export const org: Schemas['OrgSummary'] = {
  id: ORG_A,
  slug: 'example-choir',
  name: 'Example Choir',
  status: 'evaluation',
  locale: 'en',
  timeZone: 'UTC',
};
export const root = '/o/' + org.slug + '/admin/import';
export const runId = '01920000-0000-7000-8000-000000005701';
export const runPath = root + '/runs/' + runId;
const session: Schemas['SessionInfo'] = {
  person: {
    id: '01920000-0000-7000-8000-000000005702',
    email: 'example@example.test',
    displayName: 'Example Person',
    locale: 'en',
    timeZone: 'UTC',
  },
  session: {
    id: '01920000-0000-7000-8000-000000005703',
    expiresAt: '2030-01-01T00:00:00Z',
  },
};
const profile: Schemas['ImportProfile'] = {
  id: '01920000-0000-7000-8000-000000005704',
  preset: 'generic',
};
const startedAt = '2026-11-01T12:00:00Z';
const finishedAt = '2026-11-01T12:04:30Z';
export function source(
  connectionStatus: Source['connectionStatus'] = 'ok',
  connector: Source['connector'] = 'choirgenius',
): Source {
  const common = {
    hasCredentials: true,
    connectionStatus,
    connectionCheckedAt: connectionStatus === 'untested' ? null : startedAt,
    lastFetchedAt: connectionStatus === 'ok' ? finishedAt : null,
    connectorEnabled: true,
  };
  return connector === 'choirgenius'
    ? {
        ...common,
        id: '01920000-0000-7000-8000-000000005705',
        connector,
        label: 'Example site',
        config: {
          baseUrl: 'https://example.choirgenius.com',
          historyFrom: '2022-01-01',
        },
      }
    : {
        ...common,
        id: '01920000-0000-7000-8000-000000005706',
        connector,
        label: 'Example boards',
        config: {
          workspaceId: '987654',
          rosterBoardPattern: '^Roster (\\d{4})-(\\d{2})$',
          auditionsBoardPattern: '^Auditions$',
          columns: { email: 'Email' },
        },
      };
}

export function run(
  status: Run['status'],
  pending = 0,
  errorCode: Run['errorCode'] = null,
): Run {
  const terminal = ['committed', 'failed', 'cancelled'].includes(status);
  const counts: Run['counts'] = {
    entities:
      status === 'committed'
        ? {
            org_person: { created: 12, updated: 3, unchanged: 1 },
            ensemble: { created: 1, updated: 0, unchanged: 0 },
          }
        : {},
    reviews:
      status === 'awaiting_review'
        ? {
            'identity.link': { pending, decided: 1, defaulted: 0 },
            'structure.voice_part': { pending: 0, decided: 3, defaulted: 2 },
          }
        : {},
    ...(status === 'awaiting_review' && {
      planned: { org_person: 16, ensemble: 1 },
    }),
  };
  return {
    id: runId,
    status,
    mode: 'initial',
    autoCommit: false,
    wipe: false,
    requiresWipe: status === 'committed',
    wipedAt: null,
    startedAt,
    finishedAt: terminal ? finishedAt : null,
    errorCode,
    progress: {
      phase: status,
      done: status === 'fetching' ? 2 : 0,
      ...(status === 'fetching' && { total: 8 }),
    },
    counts,
  };
}

export function preview(items: Schemas['ReviewItem'][]) {
  const current = run('awaiting_review');
  current.mode = 'replay';
  current.counts.reviews = {};
  for (const { kind, status } of items) {
    const record = (current.counts.reviews[kind] ??= {
      pending: 0,
      decided: 0,
      defaulted: 0,
    });
    record[status]++;
  }
  return current;
}

export const failureMessages = {
  auth_failed: 'Check the credentials',
  unreachable: 'Try again later',
  blocked_address: 'site address was blocked',
  rate_limited: 'Try again later',
  timeout: 'Try again later',
  too_large: 'response was too large',
  unexpected_response: 'ChoirGenius or Monday returned something',
  credentials_missing: 'Enter credentials for every source',
  connector_disabled: 'connector is unavailable',
  cancelled: 'Import cancelled',
  commit_conflict: 'couldn’t commit',
  internal: 'Something went wrong during the import',
} satisfies Record<NonNullable<Run['errorCode']>, string>;

export function problem(status: number, slug: string, code?: string): Problem {
  return {
    type: 'https://jointactus.com/problems/' + slug,
    status,
    title: 'Untrusted title',
    detail: 'Untrusted detail',
    instance: 'urn:uuid:01920000-0000-7000-8000-000000005707',
    ...(code && { code }),
  };
}

export const credentials = {
  username: 'SYNTHETIC-IMPORT-CREDENTIAL-user',
  password: 'SYNTHETIC-IMPORT-CREDENTIAL-password',
  token: 'SYNTHETIC-IMPORT-CREDENTIAL-token',
};

export function reviewRevision(pass: number) {
  return '01920000-0000-7000-8000-00000003' + String(pass).padStart(4, '0');
}

export async function mockImports(page: Page) {
  await page.clock.install({ time: '2026-11-01T12:01:23Z' });
  const state = {
    admin: true,
    forbidden: false,
    monday: false,
    org: { ...org },
    profile: profile as Schemas['ImportProfile'] | null,
    sources: [source()],
    runs: [] as Run[],
    refusal: null as Problem | null,
    credentialRequests: 0,
    credentialSite: undefined as string | undefined,
    readRun: 0,
    reviewPass: 1,
    reviews: [] as Schemas['ReviewItem'][],
    clusters: [] as Schemas['ImportReviewCluster'][],
    clusterReads: 0,
    batches: [] as {
      reviewItemId: string;
      value: Schemas['ImportDecisionValue'];
    }[][],
    resets: [] as string[][],
    holdMapping: false,
    reads: 0,
    sourceReads: 0,
    headers: [] as (string | undefined)[],
    commands: [] as string[],
    startBody: null as unknown,
    sourceBody: null as unknown,
    holdCredentials: Promise.resolve(true),
  };
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const asOf = request.headers()['tactus-as-of'];
    const headers = asOf ? { 'Tactus-As-Of': asOf } : {};
    const reply = (json: unknown, status = 200) =>
      route.fulfill({
        status,
        json,
        headers,
        contentType:
          status >= 400 ? 'application/problem+json' : 'application/json',
      });
    if (path === '/api/v1/session') return reply(session);
    if (path === '/api/v1/me/orgs') return reply({ items: [state.org] });
    const prefix = '/api/v1/orgs/' + org.id;
    if (path === prefix + '/me') {
      const membership: Schemas['OrgMembership'] = {
        org: state.org,
        displayName: 'Example Person',
        orgPersonId: '01920000-0000-7000-8000-000000005708',
        capabilities: state.admin
          ? ['admin:write', 'admin:read', 'people:read']
          : ['people:read'],
      };
      return reply(membership);
    }
    expect(path.startsWith(prefix + '/imports/')).toBe(true);
    state.headers.push(asOf);
    const target = path.slice((prefix + '/imports/').length);
    if (state.forbidden) return reply(problem(403, 'forbidden'), 403);
    if (method === 'GET') {
      if (target === 'profile')
        return state.profile
          ? reply(state.profile)
          : reply(problem(404, 'not-found'), 404);
      if (target === 'connectors')
        return reply({
          items: [
            { connector: 'choirgenius', enabled: true },
            { connector: 'monday', enabled: state.monday },
          ],
        } satisfies Connectors);
      if (target === 'sources') {
        state.sourceReads++;
        return reply({ items: state.sources });
      }
      if (target === 'runs')
        return reply({
          items: state.runs.map(
            ({
              id,
              status,
              mode,
              autoCommit,
              wipe,
              requiresWipe,
              wipedAt,
              startedAt,
              finishedAt,
              errorCode,
            }) => ({
              id,
              status,
              mode,
              autoCommit,
              wipe,
              requiresWipe,
              wipedAt,
              startedAt,
              finishedAt,
              errorCode,
            }),
          ),
          nextCursor: null,
        } satisfies Runs);
      const directory = target === 'runs/' + runId + '/review-clusters';
      if (directory || target === 'runs/' + runId + '/review-items') {
        const query = new URL(request.url()).searchParams;
        const records = directory ? state.clusters : state.reviews;
        if (directory) {
          state.clusterReads++;
          expect(query.get('limit')).toBe('200');
          expect(
            [...query.keys()].every(
              (key) => key === 'limit' || key === 'cursor',
            ),
          ).toBe(true);
        } else state.reads++;
        const cursor = query.get('cursor');
        const offset = cursor
          ? records.findIndex((item) => item.id === cursor) + 1
          : 0;
        const end = offset + Number(query.get('limit') ?? 100);
        const items = records.slice(offset, end);
        return reply({
          items,
          nextCursor: end < records.length ? items.at(-1)?.id : null,
          ...(!directory && {
            reviewRevision:
              state.runs[0]?.status === 'awaiting_review'
                ? reviewRevision(state.reviewPass)
                : null,
          }),
        });
      }
      if (target.startsWith('runs/')) {
        state.readRun++;
        const current = state.runs.find((item) => 'runs/' + item.id === target);
        return current ? reply(current) : reply(problem(404, 'not-found'), 404);
      }
    }
    const action = method + ' ' + target;
    state.commands.push(action);
    if (target.endsWith('/credentials')) {
      state.credentialRequests++;
      const item = state.sources.find(
        (item) => target === 'sources/' + item.id + '/credentials',
      );
      expect(method).toBe('PUT');
      const input = request.postDataJSON() as CredentialsRequest;
      if (!item) throw new Error('Missing synthetic import source');
      if (item.connector === 'choirgenius') {
        expect(input).toEqual({
          username: credentials.username,
          password: credentials.password,
          expectedBaseUrl: expect.any(String),
        });
        state.credentialSite =
          'expectedBaseUrl' in input ? input.expectedBaseUrl : undefined;
        if (state.credentialSite !== item.config.baseUrl)
          return reply(problem(409, 'command-rejected', 'source_changed'), 409);
      } else {
        expect(input).toEqual({ token: credentials.token });
      }
      await state.holdCredentials;
    } else
      expect(request.postData() ?? '').not.toContain(
        'SYNTHETIC-IMPORT-CREDENTIAL-',
      );
    if (state.refusal) return reply(state.refusal, state.refusal.status);
    if (
      action === 'POST runs/' + runId + '/decisions' ||
      action === 'POST runs/' + runId + '/decisions/reset'
    ) {
      const input = request.postDataJSON() as {
        expectedReviewRevision?: string;
        decisions?: (typeof state.batches)[number];
        reviewItemIds?: string[];
      };
      const current = state.runs[0];
      if (!current) throw new Error('Missing synthetic import run');
      expect(current.status).toBe('awaiting_review');
      expect(input.expectedReviewRevision).toBeDefined();
      if (input.expectedReviewRevision !== reviewRevision(state.reviewPass))
        return reply(problem(409, 'command-rejected', 'review_changed'), 409);
      if (input.decisions) {
        state.batches.push(input.decisions);
        for (const { reviewItemId, value } of input.decisions) {
          const item = state.reviews.find((item) => item.id === reviewItemId);
          if (!item || item.kind !== value.kind)
            throw new Error('Unexpected decision');
          item.decidedValue = value;
          item.status = 'decided';
          item.changedSinceDecision = false;
        }
      } else if (input.reviewItemIds) {
        state.resets.push(input.reviewItemIds);
        for (const id of input.reviewItemIds) {
          const item = state.reviews.find((item) => item.id === id);
          if (!item) throw new Error('Unexpected reset');
          delete item.decidedValue;
          item.status = item.blocking ? 'pending' : 'defaulted';
        }
      }
      state.reviewPass++;
      const { mode, autoCommit, wipe, wipedAt } = current;
      const next = state.holdMapping ? run('mapping') : preview(state.reviews);
      state.runs = [{ ...next, mode, autoCommit, wipe, wipedAt }];
      return route.fulfill({ status: 202 });
    }
    if (action === 'PUT profile') {
      expect(request.postDataJSON()).toEqual({ preset: 'cantori' });
      state.profile = { ...profile, preset: 'cantori' };
      return reply(state.profile);
    }
    if (action === 'POST sources') {
      state.sourceBody = request.postDataJSON() as unknown;
      const connector =
        state.sourceBody &&
        typeof state.sourceBody === 'object' &&
        'connector' in state.sourceBody &&
        state.sourceBody.connector === 'monday'
          ? 'monday'
          : 'choirgenius';
      if (connector === 'monday') expect(state.monday).toBe(true);
      const created = {
        ...source('untested', connector),
        hasCredentials: false,
      };
      state.sources.push(created);
      return reply(created, 201);
    }
    for (const item of state.sources) {
      const address = 'sources/' + item.id;
      if (action === 'PUT ' + address + '/credentials') {
        item.hasCredentials = true;
        item.connectionStatus = 'untested';
        item.connectionCheckedAt = null;
        return route.fulfill({ status: 204 });
      }
      if (action === 'POST ' + address + '/check')
        return route.fulfill({ status: 202 });
      if (action === 'PATCH ' + address) {
        const body = request.postDataJSON() as UpdateSource;
        state.sourceBody = body;
        item.label = body.label ?? item.label;
        if (
          item.connector === 'choirgenius' &&
          body.config &&
          'historyFrom' in body.config &&
          body.config.historyFrom !== item.config.historyFrom
        ) {
          item.config = body.config;
          item.connectionStatus = 'untested';
          item.connectionCheckedAt = null;
        }
        return reply(item);
      }
      if (action === 'DELETE ' + address) {
        state.sources = state.sources.filter((s) => s.id !== item.id);
        return route.fulfill({ status: 204 });
      }
    }
    if (action === 'POST runs') {
      const body = request.postDataJSON() as StartRun;
      state.startBody = body;
      const { mode, autoCommit, wipe = false } = body;
      const started = { ...run('queued'), mode, autoCommit, wipe };
      state.runs = [started];
      return reply(started, 201);
    }
    if (
      action === 'POST runs/' + runId + '/commit' ||
      action === 'POST runs/' + runId + '/cancel'
    ) {
      const current = state.runs.find((item) => item.id === runId);
      if (!current) throw new Error('Missing synthetic import run');
      const next = run(action.endsWith('/commit') ? 'committing' : 'cancelled');
      state.runs = [
        {
          ...current,
          status: next.status,
          progress: next.progress,
          finishedAt: next.finishedAt,
        },
      ];
      return route.fulfill({ status: 202 });
    }
    throw new Error('Unexpected import request');
  });
  return state;
}
