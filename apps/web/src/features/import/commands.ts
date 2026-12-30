import type { Problem } from '@tactus/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { MessageDescriptor } from 'react-intl';
import { problemMessage } from '../../problems.ts';
import { m } from './messages.ts';
import { r } from './review/messages.ts';
import { useApi } from '../../app/context.ts';
import { isProblem } from '../../app/health.ts';
import { useOrg } from '../../org/index.ts';
import { useReadOnly } from '../../time-travel/index.ts';
import { recheckImportAccess, type StartInput } from './queries.ts';

const rejections = new Map([
  ['invalid_value', r.invalid],
  ['run_not_reviewable', r.notReady],
  ['confirm_mismatch', m.confirmMismatch],
  ['nothing_to_replay', m.nothingToReplay],
  ['wipe_required', m.replayHelp],
  ['org_not_in_evaluation', m.live],
  ['run_active', m.runActive],
  ['review_pending', m.reviewPending],
  ['run_not_cancellable', m.cannotCancel],
  ['credentials_missing', m.credentialsMissing],
  ['connector_disabled', m.disabled],
  ['source_has_refs', m.hasRefs],
  ['invalid_config', m.invalidConfig],
  ['source_changed', m.sourceChanged],
  ['no_sources', m.noSources],
]);

export type Failure =
  { message: MessageDescriptor; fields: string[]; minutes: number } | undefined;

// Keep localized descriptors and field pointers only, never a server's
// diagnostic text, including on rejected credential submissions.
function failed(error: unknown, response?: Response): Failure {
  if (!isProblem(error)) return { message: m.offline, fields: [], minutes: 1 };
  const message =
    (error.type.endsWith('/command-rejected') &&
      error.code &&
      rejections.get(error.code)) ||
    problemMessage(error);
  const fields = Array.isArray(error.errors)
    ? error.errors.map((entry) => entry.pointer)
    : [];
  const seconds = Number(response?.headers.get('Retry-After'));
  return {
    message,
    fields,
    minutes:
      Number.isSafeInteger(seconds) && seconds > 0
        ? Math.ceil(seconds / 60)
        : 1,
  };
}

type CommandResult<T> = {
  response: Response;
  data?: T;
  error?: Problem;
  onMissing?: () => Promise<unknown>;
};

export function isImportDenial(status: number): status is 403 | 404 {
  return status === 403 || status === 404;
}

// Start the request directly, including the credentials PUT. A Query mutation
// would keep the submitted variables in the mutation cache and could retry.
export function useImportCommand() {
  const api = useApi();
  const { id: orgId } = useOrg();
  const client = useQueryClient();
  const locked = useReadOnly();
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  useEffect(() => () => pending.current?.abort(), []);

  async function submit<T>(
    request: (signal: AbortSignal) => Promise<CommandResult<T> | undefined>,
    success: (data: T | undefined) => unknown,
  ) {
    if (locked || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await request(controller.signal);
      // Review can stop before writing if the suggestions have changed.
      if (!result) return;
      const { response, data, error } = result;
      // A denial still invalidates access if the editor closes during the
      // request. Share only the status, never the command or its diagnostics.
      const { status } = response;
      if (isImportDenial(status)) {
        const allowed = await recheckImportAccess(api, orgId, client, status);
        if (allowed && !controller.signal.aborted) await result.onMissing?.();
      }
      if (controller.signal.aborted) return;
      if (response.ok) await success(data);
      else setFailure(failed(error, response));
    } catch {
      if (!controller.signal.aborted) setFailure(failed(undefined));
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return {
    submit,
    busy,
    failure,
    clear: () => {
      setFailure(undefined);
    },
  };
}

export function useStartRun() {
  const api = useApi();
  const org = useOrg();
  const navigate = useNavigate();
  const { submit, ...state } = useImportCommand();
  return {
    ...state,
    start: (body: StartInput) => {
      void submit(
        (signal) =>
          api.POST('/api/v1/orgs/{orgId}/imports/runs', {
            params: { path: { orgId: org.id } },
            body,
            signal,
          }),
        (run) => {
          if (run)
            return navigate({
              to: '/o/$orgSlug/admin/import/runs/$runId',
              params: { orgSlug: org.slug, runId: run.id },
            });
        },
      );
    },
  };
}
