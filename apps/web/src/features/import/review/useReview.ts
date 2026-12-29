import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi } from '../../../app/context.ts';
import { useOrg } from '../../../org/index.ts';
import { useReadOnly } from '../../../time-travel/index.ts';
import { useImportCommand } from '../commands.ts';
import { pollInterval, reviewQuery, runQuery } from '../queries.ts';
import { stillPending, type Answer } from './model.ts';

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
  } while (document.hidden);
}

export function useReview(runId: string) {
  const api = useApi();
  const { id: orgId } = useOrg();
  const readOnly = useReadOnly();
  const command = useImportCommand();
  const [target, setTarget] = useState<string>();
  const [progress, setProgress] = useState({ done: 0, total: 0, stale: false });
  const options = runQuery(api, orgId, runId);
  const run = useQuery({
    ...options,
    ...(command.busy && { refetchInterval: false as const }),
  });
  const status = run.data?.status;
  const list = useQuery({
    ...reviewQuery(api, orgId, runId),
    enabled: status === 'awaiting_review' || command.busy,
  });
  const updating = command.busy || status === 'mapping';
  const locked = updating || readOnly || status !== 'awaiting_review';
  const params = { path: { orgId, runId } };

  function submit(input: Answer[] | string) {
    if (locked) return;
    const total = typeof input === 'string' ? 1 : input.length;
    if (!total) return;
    setProgress({ done: 0, total, stale: false });
    setTarget(
      typeof input === 'string'
        ? input
        : total === 1
          ? input[0]?.reviewItemId
          : undefined,
    );
    void command.submit(
      async (signal) => {
        let remaining = typeof input === 'string' ? [] : input;
        let done = 0;
        do {
          const batch = remaining.slice(0, 500);
          if (document.hidden) await pause(signal);
          signal.throwIfAborted();
          const response =
            typeof input === 'string'
              ? await api.POST(
                  '/api/v1/orgs/{orgId}/imports/runs/{runId}/decisions/reset',
                  { params, signal, body: { reviewItemIds: [input] } },
                )
              : await api.POST(
                  '/api/v1/orgs/{orgId}/imports/runs/{runId}/decisions',
                  { params, signal, body: { decisions: batch } },
                );
          if (!response.response.ok) return response;
          signal.throwIfAborted();
          done += typeof input === 'string' ? 1 : batch.length;
          setProgress({ done, total, stale: false });
          let result = await run.refetch({ throwOnError: true });
          while (result.data?.status === 'mapping') {
            await pause(signal);
            result = await run.refetch({ throwOnError: true });
          }
          signal.throwIfAborted();
          if (result.data?.status !== 'awaiting_review') return response;
          const { data } = await list.refetch({ throwOnError: true });
          signal.throwIfAborted();
          if (!data) return response;
          remaining = remaining.slice(batch.length);
          if (!remaining.length) return response;
          if (!stillPending(remaining, list.data ?? [], data)) {
            setProgress({ done, total, stale: true });
            return response;
          }
        } while (remaining.length);
        throw new Error('Invalid import decision batch');
      },
      () => undefined,
    );
  }
  return {
    run,
    list,
    updating,
    locked,
    progress,
    submit,
    target,
    failure: command.failure,
  };
}
