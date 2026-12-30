import { Temporal } from '@tactus/clock';
import { canTransitionImportRun } from '@tactus/domain/import-wizard';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl';
import { useApi, useClock } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { useCan, useOrg } from '../../org/index.ts';
import { NotFoundPage } from '../../routes/NotFoundPage.tsx';
import { PageError } from '../../shell/Shell.tsx';
import { CommandButton, CommandGroup } from '../../time-travel/index.ts';
import { useImportCommand } from './commands.ts';
import {
  CommandError,
  dialogClass,
  Frame,
  Loading,
  NextImport,
  Timestamp,
} from './Frame.tsx';
import { m } from './messages.ts';
import {
  isActive,
  requiresWipe,
  runQuery,
  runsQuery,
  type Run,
  type RunSummary,
} from './queries.ts';
import { connectorNames } from './SourceForms.tsx';
import { Entities, pendingCount, ReviewCounts } from './Summary.tsx';

const failures: Record<NonNullable<Run['errorCode']>, MessageDescriptor> = {
  auth_failed: m.authFailed,
  unreachable: m.tryLater,
  rate_limited: m.tryLater,
  timeout: m.tryLater,
  unexpected_response: m.unexpected,
  blocked_address: m.blocked,
  too_large: m.tooLarge,
  credentials_missing: m.credentialsMissing,
  connector_disabled: m.disabled,
  cancelled: m.cancelled,
  commit_conflict: m.conflict,
  internal: m.internal,
};

function Elapsed({ run }: { run: Run }) {
  const clock = useClock();
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    if (run.finishedAt) return;
    const interval = window.setInterval(() => {
      setNow(clock.now());
    }, 1000);
    return () => {
      window.clearInterval(interval);
    };
  }, [clock, run.finishedAt]);
  const end = run.finishedAt ? Temporal.Instant.from(run.finishedAt) : now;
  const elapsed = Math.max(
    0,
    Math.floor(
      (end.epochMilliseconds -
        Temporal.Instant.from(run.startedAt).epochMilliseconds) /
        1000,
    ),
  );
  return (
    <p className="text-sm text-muted tabular-nums">
      <FormattedMessage
        {...m.elapsed}
        values={{ minutes: Math.floor(elapsed / 60), seconds: elapsed % 60 }}
      />
    </p>
  );
}

const steps = [m.fetch, m.map, m.review, m.commit];
const currentStep = {
  queued: 0,
  fetching: 0,
  mapping: 1,
  awaiting_review: 2,
  committing: 3,
  committed: 3,
  failed: null,
  cancelled: null,
};

function Progress({ run }: { run: Run }) {
  const intl = useIntl();
  const current = currentStep[run.status];
  const { phase, done, total } = run.progress;
  return (
    <>
      <ol className="grid grid-cols-4 gap-2 text-sm">
        {steps.map((step, i) => (
          <li
            key={step.id}
            aria-current={current === i ? 'step' : undefined}
            className={
              'border-t-4 pt-2 ' +
              (current === i
                ? 'border-accent font-semibold text-accent'
                : 'border-line/35 text-muted')
            }
          >
            <FormattedMessage {...step} />
          </li>
        ))}
      </ol>
      <div className="space-y-2 rounded-lg bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className="text-xl font-semibold">
            <FormattedMessage {...m[phase]} />
          </p>
          <Elapsed run={run} />
        </div>
        {isActive(run) && phase !== 'awaiting_review' && (
          <>
            <progress
              className="block h-3 w-full overflow-hidden rounded-full accent-accent [&:not(:indeterminate)::-webkit-progress-bar]:bg-line/25 [&::-webkit-progress-value]:bg-accent [&::-moz-progress-bar]:bg-accent"
              aria-label={intl.formatMessage(m[phase])}
              {...(total === undefined
                ? {}
                : { value: done, max: Math.max(1, total) })}
            />
            {total !== undefined && (
              <p className="text-sm text-muted">
                <FormattedMessage {...m.done} values={{ done, total }} />
              </p>
            )}
          </>
        )}
      </div>
    </>
  );
}

const wipeNoticeId = 'import-wipe-notice';

function wipeMessage(run: RunSummary) {
  // A commit can fail or return to review after the wipe transaction succeeds.
  if (run.wipedAt) {
    if (run.status === 'failed') return m.wipeFailed;
    if (run.status === 'awaiting_review') return m.alreadyWiped;
    return m.wipeFinished;
  }
  if (!isActive(run)) return m.wipeSkipped;
  if (run.status === 'committing') return m.wipeInProgress;
  return run.autoCommit ? m.wipeAutomatic : m.wipeManual;
}

export function WipeNotice({ run }: { run: RunSummary }) {
  if (!run.wipe) return null;
  const warn = run.wipedAt ? run.status === 'failed' : isActive(run);
  return (
    <section
      aria-live="polite"
      aria-atomic="true"
      className={
        'space-y-1 rounded-lg border-s-4 bg-surface p-4 ' +
        (warn ? 'border-danger' : 'border-line')
      }
    >
      <h2 className="text-lg font-semibold">
        <FormattedMessage {...m.wipe} />
      </h2>
      <p id={wipeNoticeId}>
        <FormattedMessage
          {...wipeMessage(run)}
          values={{ time: run.wipedAt && <Timestamp value={run.wipedAt} /> }}
        />
      </p>
    </section>
  );
}

function Actions({
  run,
  refresh,
}: {
  run: Run;
  refresh: () => Promise<unknown>;
}) {
  const api = useApi();
  const org = useOrg();
  const navigate = useNavigate();
  const command = useImportCommand();
  const dialog = useRef<HTMLDialogElement>(null);
  const params = { path: { orgId: org.id, runId: run.id } };
  const pending = pendingCount(run);
  const wipeDescription = run.wipe ? wipeNoticeId : undefined;
  if (run.status === 'committing') return null;
  return (
    <CommandGroup>
      <div className="flex flex-wrap gap-3">
        {run.status === 'awaiting_review' && (
          <>
            <Button variant={pending ? 'default' : 'outline'} asChild>
              <Link
                to="/o/$orgSlug/admin/import/runs/$runId/review"
                params={{ orgSlug: org.slug, runId: run.id }}
                aria-describedby={wipeDescription}
              >
                <FormattedMessage {...m.review} />
              </Link>
            </Button>
            <CommandButton
              aria-describedby={wipeDescription}
              disabled={
                pending > 0 || command.busy || org.status !== 'evaluation'
              }
              onClick={() => {
                void command.submit(
                  (signal) =>
                    api.POST(
                      '/api/v1/orgs/{orgId}/imports/runs/{runId}/commit',
                      { params, signal },
                    ),
                  refresh,
                );
              }}
            >
              <FormattedMessage
                {...(pending ? m.pendingCommit : m.commit)}
                values={{ count: pending }}
              />
            </CommandButton>
          </>
        )}
        {!run.wipedAt && canTransitionImportRun(run.status, 'cancelled') && (
          <>
            <CommandButton
              variant="link"
              disabled={command.busy}
              aria-haspopup="dialog"
              onClick={() => dialog.current?.showModal()}
            >
              <FormattedMessage {...m.cancel} />
            </CommandButton>
            <dialog
              ref={dialog}
              className={dialogClass}
              aria-labelledby="cancel-run-title"
            >
              <h2 id="cancel-run-title" className="text-xl font-semibold">
                <FormattedMessage {...m.cancelRun} />
              </h2>
              <p>
                <FormattedMessage {...m.cancelHelp} />
              </p>
              <div className="flex flex-wrap justify-end gap-3">
                <Button
                  variant="outline"
                  onClick={() => dialog.current?.close()}
                >
                  <FormattedMessage {...m.keepRunning} />
                </Button>
                <CommandButton
                  disabled={command.busy}
                  onClick={() => {
                    dialog.current?.close();
                    void command.submit(
                      (signal) =>
                        api.POST(
                          '/api/v1/orgs/{orgId}/imports/runs/{runId}/cancel',
                          { params, signal },
                        ),
                      () => {
                        void navigate({
                          to: '/o/$orgSlug/admin/import/sources',
                          params: { orgSlug: org.slug },
                        });
                      },
                    );
                  }}
                >
                  <FormattedMessage {...m.confirmCancel} />
                </CommandButton>
              </div>
            </dialog>
          </>
        )}
      </div>
      <CommandError failure={command.failure} />
    </CommandGroup>
  );
}

// The review landing page shares the live run query. The individual editors
// under /review/… can invalidate this same query after saving decisions.
export function RunPage({ review = false }: { review?: boolean }) {
  const { runId } = useParams({ strict: false });
  const org = useOrg();
  const people = useCan('people:read');
  const api = useApi();
  const query = useQuery(runQuery(api, org.id, runId ?? ''));
  const { data: run, error } = query;
  const ended = run?.status === 'failed' || run?.status === 'cancelled';
  const checkHistory =
    !review && ended && org.status === 'evaluation' && !requiresWipe(run);
  const history = useQuery({
    ...runsQuery(api, org.id),
    enabled: checkHistory,
  });
  if (error || (checkHistory && history.error))
    return <PageError error={error ?? history.error} />;
  if (run === null) return <NotFoundPage />;
  if (!run) return <Loading />;
  const recoveryRuns = checkHistory ? history.data : [run];
  return (
    <Frame page={review ? 'review' : 'run'}>
      <Progress run={run} />
      <WipeNotice run={run} />
      {review ? (
        <>
          <ReviewCounts run={run} details />
          <Button asChild variant="outline">
            <Link
              to="/o/$orgSlug/admin/import/runs/$runId"
              params={{ orgSlug: org.slug, runId: run.id }}
            >
              <FormattedMessage {...m.viewRun} />
            </Link>
          </Button>
        </>
      ) : (
        <>
          {run.status === 'awaiting_review' && (
            <>
              <Entities run={run} />
              <ReviewCounts run={run} />
            </>
          )}
          {isActive(run) && (
            <Actions run={run} refresh={() => query.refetch()} />
          )}
          {run.status === 'committed' && (
            <>
              <Entities run={run} />
              {people && (
                <Button asChild>
                  <Link to="/o/$orgSlug/people" params={{ orgSlug: org.slug }}>
                    <FormattedMessage {...m.browse} />
                  </Link>
                </Button>
              )}
            </>
          )}
          {ended && (
            <>
              {run.status === 'failed' && (
                <p role="alert" className="text-danger">
                  <FormattedMessage
                    {...failures[run.errorCode ?? 'internal']}
                    values={connectorNames}
                  />
                </p>
              )}
              {recoveryRuns && (
                <NextImport runs={recoveryRuns}>
                  <Button asChild>
                    <Link
                      to="/o/$orgSlug/admin/import/sources"
                      params={{ orgSlug: org.slug }}
                    >
                      <FormattedMessage {...m.again} />
                    </Link>
                  </Button>
                </NextImport>
              )}
            </>
          )}
        </>
      )}
    </Frame>
  );
}
