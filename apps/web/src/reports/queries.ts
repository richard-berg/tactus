import type { components, Problem } from '@tactus/api-client';
import { queryOptions } from '@tanstack/react-query';
import { isProblem, type ApiClient } from '../app/health.ts';
import { orgQueryKey } from '../org/index.ts';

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

export function choicesQuery(api: ApiClient, orgId: string, period: Period) {
  return queryOptions({
    queryKey: orgQueryKey(orgId, 'reports', 'events', period),
    queryFn: async ({ signal }) =>
      result(
        await api.GET('/api/v1/orgs/{orgId}/reports/attendance-events', {
          params: { path: { orgId }, query: { period } },
          signal,
        }),
      ).items,
    gcTime: 0,
    retry: false,
  });
}

export function debriefQuery(
  api: ApiClient,
  orgId: string,
  eventId: string,
  overrides: Overrides,
) {
  return queryOptions({
    queryKey: orgQueryKey(orgId, 'reports', 'debrief', eventId, overrides),
    queryFn: async ({ signal }) =>
      result(
        await api.GET('/api/v1/orgs/{orgId}/reports/rehearsal-debrief', {
          params: { path: { orgId }, query: { eventId, ...overrides } },
          signal,
        }),
      ),
    gcTime: 0,
    retry: false,
  });
}

export function dashboardQuery(api: ApiClient, orgId: string, eventId: string) {
  return queryOptions({
    queryKey: orgQueryKey(orgId, 'reports', 'pre-rehearsal', eventId),
    queryFn: async ({ signal }) =>
      result(
        await api.GET('/api/v1/orgs/{orgId}/reports/pre-rehearsal', {
          params: { path: { orgId }, query: { eventId } },
          signal,
        }),
      ),
    gcTime: 0,
    retry: false,
  });
}

export function ensemblesQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    queryKey: orgQueryKey(orgId, 'ensembles'),
    queryFn: async ({ signal }) =>
      result(
        await api.GET('/api/v1/orgs/{orgId}/ensembles', {
          params: { path: { orgId } },
          signal,
        }),
      ).items,
    gcTime: 0,
    retry: false,
  });
}

const policyPath =
  '/api/v1/orgs/{orgId}/ensembles/{ensembleId}/attendance-policy';
export function policyQuery(api: ApiClient, orgId: string, ensembleId: string) {
  return queryOptions({
    queryKey: orgQueryKey(orgId, 'attendance-policy', ensembleId),
    queryFn: async ({ signal }) =>
      result(
        await api.GET(policyPath, {
          params: { path: { orgId, ensembleId } },
          signal,
        }),
      ).policy,
    gcTime: 0,
    retry: false,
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
    queryKey: orgQueryKey(orgId, 'reports', 'pipeline'),
    queryFn: async ({ signal }) =>
      result(
        await api.GET('/api/v1/orgs/{orgId}/reports/pipeline', {
          params: { path: { orgId } },
          signal,
        }),
      ),
    gcTime: 0,
    retry: false,
  });
}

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
    await api.PUT('/api/v1/orgs/{orgId}/reports/pipeline/sections', {
      params,
      body: { sections },
    }),
  );
}
