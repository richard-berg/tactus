import type { components } from '@tactus/api-client';
import { Temporal } from '@tactus/clock';
import { EVENT_WINDOW_HOURS } from '@tactus/domain/seasons';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { isProblem, type ApiClient } from '../app/health.ts';
import { AccessDenied, orgQueryKey } from '../org/queries.ts';
import {
  allPages,
  type EventSummary,
  type Production,
} from '../schedule/queries.ts';

export type Capture = components['schemas']['CapturedMail'];
export type Summary = components['schemas']['CapturedMailSummary'];
export type Entry = components['schemas']['MailAllowlistEntry'];
export type Target = components['schemas']['ReplayTarget'];
export type Subject = NonNullable<
  Extract<Target, { kind: 'reminder_rule' }>['subject']
>;
export type SubjectOption = {
  id: string;
  name: string;
} & ({ startsAt: string | null } | { startDate: string; endDate: string });
export type Result = components['schemas']['ReplayResult'];

const origin = z.enum(['report', 'reminder', 'list', 'notification']);
export const origins = origin.options;
const reason = z.enum(['not_allowlisted', 'replay']);
type Filters = Partial<Pick<Summary, 'origin' | 'reason'>> & {
  originId?: string;
};

export function outboxSearch(search: Record<string, unknown>): Filters {
  const source = origin.safeParse(search['origin']);
  const why = reason.safeParse(search['reason']);
  const id = z.uuid().safeParse(search['originId']);
  return {
    ...(source.success && { origin: source.data }),
    ...(why.success && { reason: why.data }),
    ...(id.success && { originId: id.data }),
  };
}

const options = { gcTime: 0, retry: false } as const;

export class EvaluationError extends Error {
  readonly problem;
  constructor(error: unknown) {
    super('Evaluation request failed');
    this.problem = isProblem(error) ? error : undefined;
  }
}

function failed(status: number, error: unknown): never {
  if (status === 403) throw new AccessDenied();
  throw new EvaluationError(error);
}

export function outboxQuery(api: ApiClient, orgId: string, filters: Filters) {
  return infiniteQueryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'evaluation', 'outbox', filters),
    initialPageParam: null as string | null,
    queryFn: async ({ signal, pageParam }) => {
      const { data, error, response } = await api.GET(
        '/api/v1/orgs/{orgId}/captured-mail',
        {
          params: {
            path: { orgId },
            query: { ...filters, ...(pageParam && { cursor: pageParam }) },
          },
          signal,
        },
      );
      return data ?? failed(response.status, error);
    },
    getNextPageParam: (page) => page.nextCursor,
  });
}

export function captureQuery(
  api: ApiClient,
  orgId: string,
  capturedMailId: string,
) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'evaluation', 'message', capturedMailId),
    queryFn: async ({ signal }) => {
      if (!z.uuid().safeParse(capturedMailId).success) return null;
      const { data, error, response } = await api.GET(
        '/api/v1/orgs/{orgId}/captured-mail/{capturedMailId}',
        {
          params: { path: { orgId, capturedMailId } },
          signal,
        },
      );
      if (response.status === 404) return null;
      return data ?? failed(response.status, error);
    },
  });
}

export function allowlistQuery(api: ApiClient, orgId: string) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'evaluation', 'allowlist'),
    queryFn: async ({ signal }) => {
      const { data, error, response } = await api.GET(
        '/api/v1/orgs/{orgId}/mail-allowlist',
        {
          params: { path: { orgId } },
          signal,
        },
      );
      return data?.items ?? failed(response.status, error);
    },
  });
}

type Choice = {
  id: string;
  name: string;
  active: boolean;
  subject: Subject['type'] | null;
};
export function targetsQuery(
  api: ApiClient,
  orgId: string,
  kind: Target['kind'],
) {
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'evaluation', 'targets', kind),
    queryFn: async ({ signal }): Promise<Choice[]> => {
      const request = { params: { path: { orgId } }, signal };
      if (kind === 'report_schedule') {
        const { data, error, response } = await api.GET(
          '/api/v1/orgs/{orgId}/report-schedules',
          request,
        );
        if (!data) failed(response.status, error);
        return data.items.map(({ id, name, active }) => ({
          id,
          name,
          active,
          subject: null,
        }));
      }
      const { data, error, response } = await api.GET(
        '/api/v1/orgs/{orgId}/reminder-rules',
        request,
      );
      if (!data) failed(response.status, error);
      return data.items.map(({ id, name, active, trigger }) => ({
        id,
        name,
        active,
        subject:
          trigger.kind === 'event_relative'
            ? 'event'
            : trigger.kind === 'production_start_relative'
              ? 'production'
              : null,
      }));
    },
  });
}

export function subjectsQuery(
  api: ApiClient,
  orgId: string,
  type: Subject['type'] | null,
  at: Temporal.Instant | null,
) {
  const range =
    type === 'event' && at
      ? {
          from: at.subtract({ hours: EVENT_WINDOW_HOURS / 2 }).toString(),
          to: at.add({ hours: EVENT_WINDOW_HOURS / 2 }).toString(),
        }
      : null;
  return queryOptions({
    ...options,
    queryKey: orgQueryKey(orgId, 'evaluation', 'subjects', type, range),
    enabled: type === 'production' || range !== null,
    queryFn: async ({ signal }): Promise<SubjectOption[]> => {
      if (range) {
        const { items } = await allPages<EventSummary>(async (cursor) => {
          const { data, error, response } = await api.GET(
            '/api/v1/orgs/{orgId}/events',
            {
              params: { path: { orgId }, query: { ...range, ...cursor } },
              signal,
            },
          );
          return data ?? failed(response.status, error);
        });
        return items
          .sort((a, b) => Temporal.Instant.compare(a.startsAt, b.startsAt))
          .map(({ id, title: name, startsAt, allDay, startDate, endDate }) =>
            allDay && startDate && endDate
              ? { id, name, startDate, endDate }
              : { id, name, startsAt },
          );
      }
      if (type !== 'production') return [];
      const { items } = await allPages<Production>(async (query) => {
        const { data, error, response } = await api.GET(
          '/api/v1/orgs/{orgId}/productions',
          {
            params: { path: { orgId }, query },
            signal,
          },
        );
        return data ?? failed(response.status, error);
      });
      return items.map(({ id, name, span }) => ({
        id,
        name,
        startsAt: span?.from ?? null,
      }));
    },
  });
}
