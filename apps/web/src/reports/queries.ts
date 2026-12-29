import type { components, Problem } from '@tactus/api-client';
import { Temporal } from '@tactus/clock';
import { queryOptions } from '@tanstack/react-query';
import { isProblem, type ApiClient } from '../app/health.ts';
import { allPages } from '../app/pagination.ts';
import { orgAccessOptions, orgQueryKey } from '../org/queries.ts';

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
  constructor(readonly problem: Problem | undefined) {
    super('Report request failed');
  }
}

function result<T>({ data, error }: { data?: T; error?: unknown }): T {
  if (data === undefined)
    throw new ReportError(isProblem(error) ? error : undefined);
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

export async function savePolicy(
  api: ApiClient,
  orgId: string,
  ensembleId: string,
  body: PolicyInput,
) {
  return result(
    await api.PUT(policyPath, {
      params: { path: { orgId, ensembleId } },
      body,
    }),
  ).policy;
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

export async function updatePipeline(
  api: ApiClient,
  orgId: string,
  next: 'install' | PipelineView['sections'],
) {
  const params = { path: { orgId } };
  if (next === 'install')
    return result(
      await api.POST('/api/v1/orgs/{orgId}/reports/pipeline/presets', {
        params,
        body: {},
      }),
    );
  const sections = next.map(({ groupId, emphasis }) => ({ groupId, emphasis }));
  return result(
    await api.PUT(pipelineSectionsPath, {
      params,
      body: { sections },
    }),
  );
}
