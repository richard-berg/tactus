import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useApi } from '../../../app/context.ts';
import { isProblem } from '../../../app/health.ts';
import { sessionQuery } from '../../../auth/session.ts';
import { useOrg } from '../../../org/index.ts';
import { useReadOnly } from '../../../time-travel/index.ts';
import { isImportDenial, useImportCommand } from '../commands.ts';
import {
  pollInterval,
  reviewClustersQuery,
  reviewQuery,
  runQuery,
} from '../queries.ts';
import {
  countsMatch,
  directoryTarget,
  stillCurrent,
  type Answer,
  type SaveMode,
} from './model.ts';

// Wait on the same cadence as the run page. Abort on navigation or viewer
// change, including between batches. Never submit a later batch in a hidden tab.
async function pause(signal: AbortSignal) {
  do {
    signal.throwIfAborted();
    await new Promise<void>((resolve) => {
      function finish() {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      }
      const timer = window.setTimeout(finish, pollInterval);
      signal.addEventListener('abort', finish);
    });
    signal.throwIfAborted();
  } while (document.visibilityState === 'hidden');
}

export function useReview(runId: string) {
  const api = useApi();
  const client = useQueryClient();
  const session = sessionQuery(api);
  const {
    data: viewer,
    isError: unconfirmed,
    isFetching: checking,
  } = useQuery({
    ...session,
    enabled: false,
  });
  const { id: orgId } = useOrg();
  const readOnly = useReadOnly();
  const command = useImportCommand();
  const [target, setTarget] = useState<string>();
  const [progress, setProgress] = useState({ done: 0, total: 0, stale: false });
  const automatic = !command.busy && !checking && !unconfirmed;
  const run = useQuery({
    ...runQuery(api, orgId, runId),
    enabled: !!viewer && !unconfirmed,
    ...(!automatic && { refetchInterval: false as const }),
    refetchOnWindowFocus: !command.busy,
  });
  const status = run.data?.status;
  const list = useQuery({
    ...reviewQuery(api, orgId, runId),
    enabled:
      !!viewer &&
      !unconfirmed &&
      (status === 'awaiting_review' || command.busy),
    refetchOnWindowFocus: !command.busy,
  });
  const counts = status === 'awaiting_review' && run.data?.counts.reviews;
  const mismatch = Boolean(
    counts &&
    list.data &&
    (!list.data.reviewRevision || !countsMatch(counts, list.data.items)),
  );
  // A remap can interrupt several reads and finish with identical counts.
  // Retry an incomplete preview after each successful foreground run poll.
  const retryAfter = mismatch && run.dataUpdatedAt;
  const { refetch } = list;
  useEffect(() => {
    if (retryAfter !== false && automatic)
      void refetch({ cancelRefetch: false });
  }, [retryAfter, automatic, refetch]);
  const updating = command.busy || status === 'mapping' || mismatch;
  const locked = updating || readOnly || status !== 'awaiting_review';
  const clusters = reviewClustersQuery(api, orgId, runId, viewer?.session.id);
  const params = { path: { orgId, runId } };

  function submit(input: Answer[] | string, mode: SaveMode = 'decision') {
    const before = list.data?.items;
    const displayedRevision = list.data?.reviewRevision;
    if (locked || !before) return;
    const total = typeof input === 'string' ? 1 : input.length;
    if (!total) return;
    setProgress({ done: 0, total, stale: false });
    setTarget(
      typeof input === 'string'
        ? input
        : total === 1 && mode === 'decision'
          ? input[0]?.reviewItemId
          : undefined,
    );
    void command.submit(
      async (signal) => {
        // Visibility alone proves nothing about the cookie. Join a pending
        // shell check before reading and probe afresh before every write.
        async function confirmViewer(probe = false) {
          if (document.visibilityState === 'hidden') await pause(signal);
          signal.throwIfAborted();
          const state = client.getQueryState(session.queryKey);
          if (!viewer || !state?.data || state.status !== 'success')
            throw new Error('Missing import viewer');
          if (probe || state.fetchStatus !== 'idle')
            await client.query(session);
          signal.throwIfAborted();
          const current = client.getQueryState(session.queryKey);
          if (
            document.visibilityState === 'hidden' ||
            current?.status !== 'success' ||
            current.fetchStatus !== 'idle' ||
            current.data?.session.id !== viewer.session.id ||
            current.data.person.id !== viewer.person.id
          )
            throw new Error('Unconfirmed import viewer');
        }
        async function readItems() {
          await confirmViewer();
          const { data } = await list.refetch({ throwOnError: true });
          signal.throwIfAborted();
          return data;
        }
        async function readTargets() {
          await confirmViewer();
          return client.query(clusters);
        }
        async function refresh() {
          await confirmViewer();
          let result = await run.refetch({ throwOnError: true });
          while (result.data?.status === 'mapping') {
            await pause(signal);
            await confirmViewer();
            result = await run.refetch({ throwOnError: true });
          }
          if (result.data?.status === 'awaiting_review') return readItems();
          return undefined;
        }

        let remaining = typeof input === 'string' ? [] : input;
        let done = 0;
        // Check the chosen person separately, then read the source item
        // last in case the directory is large.
        const targets = remaining.some(directoryTarget)
          ? await readTargets()
          : [];
        let rows = await readItems();
        while (rows) {
          const intended = typeof input === 'string' ? input : remaining;
          await confirmViewer(true);
          const { items, reviewRevision: expectedReviewRevision } = rows;
          if (
            !expectedReviewRevision ||
            // Grid answers store just the cluster key. A remap after checking
            // the directory can redirect that key without changing the row.
            (remaining.some((answer) => answer.gridRevision !== undefined) &&
              expectedReviewRevision !== displayedRevision) ||
            !stillCurrent(intended, before, items, mode, targets)
          ) {
            setProgress({ done, total, stale: true });
            if (!expectedReviewRevision) await refresh();
            else await run.refetch({ throwOnError: true });
            return;
          }
          const batch = remaining
            .slice(0, 500)
            .map(({ reviewItemId, value }) => ({ reviewItemId, value }));
          let denied = false;
          try {
            const response =
              typeof input === 'string'
                ? await api.POST(
                    '/api/v1/orgs/{orgId}/imports/runs/{runId}/decisions/reset',
                    {
                      params,
                      signal,
                      body: { reviewItemIds: [input], expectedReviewRevision },
                    },
                  )
                : await api.POST(
                    '/api/v1/orgs/{orgId}/imports/runs/{runId}/decisions',
                    {
                      params,
                      signal,
                      body: { decisions: batch, expectedReviewRevision },
                    },
                  );
            // Recheck access before any run read can stall or mask the denial.
            // A missing item still needs reconciliation for a confirmed admin.
            denied = isImportDenial(response.response.status);
            if (denied) return { ...response, onMissing: refresh };
            if (
              response.response.status === 409 &&
              isProblem(response.error) &&
              response.error.type.endsWith('/command-rejected') &&
              response.error.code === 'review_changed'
            ) {
              setProgress({ done, total, stale: true });
              return;
            }
            if (!response.response.ok) return response;
            signal.throwIfAborted();
            done += typeof input === 'string' ? 1 : batch.length;
            setProgress({ done, total, stale: false });
            remaining = remaining.slice(batch.length);
            if (!remaining.length) return response;
          } finally {
            // A lost response can still mean a committed decision. Refresh
            // the run and proposals even on failure, without retrying a POST.
            if (!denied && !signal.aborted) rows = await refresh();
          }
        }
      },
      () => undefined,
    );
  }
  return {
    run,
    list,
    clusters: {
      ...clusters,
      enabled:
        !!viewer &&
        !checking &&
        !unconfirmed &&
        !updating &&
        status === 'awaiting_review',
    },
    unconfirmed,
    updating,
    locked,
    progress,
    submit,
    target,
    failure: command.failure,
  };
}
