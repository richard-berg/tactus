import type { components, Problem } from '@tactus/api-client';
import { Temporal } from '@tactus/clock';
import {
  mutationOptions,
  queryOptions,
  type QueryClient,
} from '@tanstack/react-query';
import { isProblem, type ApiClient } from '../app/health.ts';
import { allPages } from '../app/pagination.ts';
import { pipelineAccess } from '../org/access.ts';
import {
  orgAccessOptions,
  orgQueryKey,
  recheckOnDenial,
  refreshQueries,
} from '../org/queries.ts';

type Schemas = components['schemas'];
export type EventChoice = Schemas['AttendanceReportEvent'];
export type Dashboard = Schemas['PreRehearsalDashboard'];
export type DebriefReport = Schemas['RehearsalDebrief'];
export type PipelineView = Schemas['PipelineView'];
export type PolicyInput = Schemas['AttendancePolicyInput'];
export type Period = 'past' | 'upcoming';
export type Overrides = {
  atRiskThreshold?: string;
  countProjected?: 'true' | 'false';
};

export class ReportError extends Error {
  constructor(
    readonly problem: Problem | undefined,
    readonly status: number,
  ) {
    super('Report request failed');
  }
}

function result<T>({
  data,
  error,
  response,
}: {
  data?: T;
  error?: unknown;
  response: Response;
}): T {
  if (data === undefined)
    throw new ReportError(
      isProblem(error) ? error : undefined,
      response.status,
    );
  return data;
}

// A manager can lose one production while retaining the same membership
// and report navigation. Replace pending reads of both choices and reports.
const attendanceOptions = { ...orgAccessOptions, gcTime: 0 } as const;

export function choicesQuery(api: ApiClient, orgId: string, period: Period) {
  return queryOptions({
    ...attendanceOptions,
    queryKey: orgQueryKey(orgId, 'reports', 'events', period),
    queryFn: async ({ signal }) => {
      const { items } = await allPages<EventChoice>(async (cursor) =>
        result(
          await api.GET('/api/v1/orgs/{orgId}/reports/attendance-events', {
            params: { path: { orgId }, query: { period, ...cursor } },
            signal,
          }),
        ),
      );
      // Match each report's default event, including its ID tie-breaker.
      return items.sort((a, b) =>
        period === 'past'
          ? Temporal.Instant.compare(b.endsAt, a.endsAt) ||
            b.id.localeCompare(a.id)
          : Temporal.Instant.compare(a.startsAt, b.startsAt) ||
            a.id.localeCompare(b.id),
      );
    },
  });
}

export function debriefQuery(
  api: ApiClient,
  orgId: string,
  eventId: string,
  overrides: Overrides,
) {
  return queryOptions({
    ...attendanceOptions,
    queryKey: orgQueryKey(orgId, 'reports', 'debrief', eventId, overrides),
    queryFn: async ({ signal }) =>
      result(
        await api.GET('/api/v1/orgs/{orgId}/reports/rehearsal-debrief', {
          params: { path: { orgId }, query: { eventId, ...overrides } },
          signal,
        }),
      ),
  });
}

export function dashboardQuery(api: ApiClient, orgId: string, eventId: string) {
  return queryOptions({
    ...attendanceOptions,
    queryKey: orgQueryKey(orgId, 'reports', 'pre-rehearsal', eventId),
    queryFn: async ({ signal }) =>
      result(
        await api.GET('/api/v1/orgs/{orgId}/reports/pre-rehearsal', {
          params: { path: { orgId }, query: { eventId } },
          signal,
        }),
      ),
  });
}

// Match the editor mutations. An offline hint must not pause a refresh
// after the API has accepted a change.
const editorOptions = {
  networkMode: 'always',
  retry: false,
  gcTime: 0,
} as const;

export function ensemblesQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    ...editorOptions,
    queryKey: orgQueryKey(orgId, 'ensembles'),
    queryFn: async ({ signal }) => {
      const { items } = await allPages<Schemas['AttendancePolicyEnsemble']>(
        async (query) =>
          result(
            await api.GET('/api/v1/orgs/{orgId}/ensembles', {
              params: { path: { orgId }, query },
              signal,
            }),
          ),
      );
      return items.sort(
        (a, b) =>
          Number(b.isDefault) - Number(a.isDefault) ||
          a.name.localeCompare(b.name) ||
          a.id.localeCompare(b.id),
      );
    },
  });
}

const policyPath =
  '/api/v1/orgs/{orgId}/ensembles/{ensembleId}/attendance-policy';
export function policyQuery(api: ApiClient, orgId: string, ensembleId: string) {
  return queryOptions({
    ...editorOptions,
    queryKey: orgQueryKey(orgId, 'attendance-policy', ensembleId),
    queryFn: async ({ signal }) =>
      result(
        await api.GET(policyPath, {
          params: { path: { orgId, ensembleId } },
          signal,
        }),
      ).policy,
  });
}

const versionPath =
  '/api/v1/orgs/{orgId}/ensembles/{ensembleId}/attendance-policy/versions';

export function versionsQuery(
  api: ApiClient,
  orgId: string,
  ensembleId: string,
) {
  return queryOptions({
    ...attendanceOptions,
    // A save refreshes both the active definition and the recorded versions.
    queryKey: orgQueryKey(orgId, 'attendance-policy', ensembleId, 'versions'),
    queryFn: async ({ signal }) => {
      const { items } = await allPages<Schemas['AttendancePolicyVersion']>(
        async (query) =>
          result(
            await api.GET(versionPath, {
              params: { path: { orgId, ensembleId }, query },
              signal,
            }),
          ),
      );
      return items.sort((a, b) => b.revision - a.revision);
    },
  });
}

export function policyMutation(
  api: ApiClient,
  orgId: string,
  ensembleId: string,
  client: QueryClient,
) {
  return mutationOptions({
    ...editorOptions,
    mutationFn: async (body: Schemas['AttendancePolicyVersionInput']) => {
      const params = { path: { orgId, ensembleId } };
      const { effectiveAt, adoptProductionIds, ...policy } = body;
      if (effectiveAt !== undefined || adoptProductionIds?.length)
        return result(await api.POST(versionPath, { params, body }));
      return result(await api.PUT(policyPath, { params, body: policy })).policy;
    },
    onSuccess: () =>
      Promise.all([
        refreshQueries(client, {
          queryKey: orgQueryKey(orgId, 'attendance-policy', ensembleId),
        }),
        refreshQueries(client, {
          queryKey: orgQueryKey(orgId, 'reports', 'debrief'),
        }),
        refreshQueries(client, {
          queryKey: orgQueryKey(orgId, 'reports', 'threshold-preview'),
        }),
        refreshQueries(client, {
          queryKey: orgQueryKey(orgId, 'reports', 'condition-preview'),
        }),
      ]),
    onError: recheckOnDenial(
      api,
      orgId,
      client,
      'admin:write',
      ['ensembles'],
      ['attendance-policy'],
    ),
  });
}

export function pipelineQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    ...editorOptions,
    queryKey: orgQueryKey(orgId, 'reports', 'pipeline'),
    queryFn: async ({ signal }) =>
      result(
        await api.GET('/api/v1/orgs/{orgId}/reports/pipeline', {
          params: { path: { orgId } },
          signal,
        }),
      ),
  });
}

const pipelineSectionsPath = '/api/v1/orgs/{orgId}/reports/pipeline/sections';
export const pipelineSectionsOperation = 'PUT ' + pipelineSectionsPath;

export function pipelineMutation(
  api: ApiClient,
  orgId: string,
  client: QueryClient,
) {
  return mutationOptions({
    ...editorOptions,
    mutationFn: async (next: 'install' | PipelineView['sections']) => {
      const params = { path: { orgId } };
      if (next === 'install')
        return result(
          await api.POST('/api/v1/orgs/{orgId}/reports/pipeline/presets', {
            params,
            body: {},
          }),
        );
      const sections = next.map(({ groupId, emphasis }) => ({
        groupId,
        emphasis,
      }));
      return result(
        await api.PUT(pipelineSectionsPath, {
          params,
          body: { sections },
        }),
      );
    },
    onSuccess: () =>
      refreshQueries(client, {
        queryKey: orgQueryKey(orgId, 'reports', 'pipeline'),
      }),
    onError: recheckOnDenial(api, orgId, client, pipelineAccess, [
      'reports',
      'pipeline',
    ]),
  });
}

// This POST has no effects. Treat its response like an attendance report,
// including cancellation and replacing stale reads on a permission refresh.
export function conditionPreviewQuery(
  api: ApiClient,
  orgId: string,
  eventId: string,
  expectedScope: Pick<PolicyInput, 'scope' | 'windowDays'> & {
    ensembleId: string;
  },
  position: number,
  condition: Schemas['AttendanceCondition'],
) {
  const body = { expectedScope, position, condition };
  return queryOptions({
    ...attendanceOptions,
    queryKey: orgQueryKey(orgId, 'reports', 'condition-preview', eventId, body),
    queryFn: async ({ signal }) =>
      result(
        await api.POST(
          '/api/v1/orgs/{orgId}/events/{eventId}/attendance-policy/condition-preview',
          {
            params: { path: { orgId, eventId } },
            body,
            signal,
          },
        ),
      ),
  });
}

export type StepProposal = { thresholds: string[] } | { versionId: string };

export function stepPreviewQuery(
  api: ApiClient,
  orgId: string,
  eventId: string,
  expectedScope: Pick<PolicyInput, 'scope' | 'windowDays'> & {
    ensembleId: string;
  },
  proposal: StepProposal,
) {
  return queryOptions({
    ...attendanceOptions,
    queryKey: orgQueryKey(
      orgId,
      'reports',
      'threshold-preview',
      eventId,
      expectedScope,
      proposal,
    ),
    queryFn: async ({
      signal,
    }): Promise<
      Schemas['AttendanceThresholdPreview'] &
        Partial<
          Pick<
            Schemas['AttendanceVersionPreview'],
            'currentScope' | 'proposedScope'
          >
        >
    > => {
      const params = { path: { orgId, eventId } };
      if ('versionId' in proposal)
        return result(
          await api.POST(
            '/api/v1/orgs/{orgId}/events/{eventId}/attendance-policy/version-preview',
            {
              params,
              body: { expectedScope, versionId: proposal.versionId },
              signal,
            },
          ),
        );
      return result(
        await api.POST(
          '/api/v1/orgs/{orgId}/events/{eventId}/attendance-policy/threshold-preview',
          {
            params,
            body: { expectedScope, thresholds: proposal.thresholds },
            signal,
          },
        ),
      );
    },
  });
}
