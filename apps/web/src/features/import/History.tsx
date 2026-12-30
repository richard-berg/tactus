import { useQueries, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { useApi } from '../../app/context.ts';
import { Button } from '../../components/ui/button.tsx';
import { useOrg } from '../../org/index.ts';
import { PageError } from '../../shell/Shell.tsx';
import { CommandButton, useReadOnly } from '../../time-travel/index.ts';
import { useStartRun } from './commands.ts';
import {
  CommandError,
  dialogClass,
  Frame,
  inputClass,
  Loading,
  Timestamp,
} from './Frame.tsx';
import { m } from './messages.ts';
import {
  isActive,
  requiresWipe,
  type Run,
  runQuery,
  runsQuery,
  type RunSummary,
} from './queries.ts';
import { pendingCount } from './Summary.tsx';

function Wipe({ active }: { active: boolean }) {
  const org = useOrg();
  const readOnly = useReadOnly();
  const dialog = useRef<HTMLDialogElement>(null);
  const [slug, setSlug] = useState('');
  const { start, busy, failure, clear } = useStartRun();
  const confirmed = !readOnly && !active && !busy && slug === org.slug;
  return (
    <>
      <CommandButton
        variant="outline"
        className="text-danger"
        disabled={active || busy}
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        <FormattedMessage {...m.wipe} />
      </CommandButton>
      <dialog
        ref={dialog}
        aria-labelledby="wipe-title"
        className={dialogClass}
        onClose={() => {
          setSlug('');
          clear();
        }}
      >
        <h2 id="wipe-title" className="text-xl font-bold">
          <FormattedMessage {...m.wipe} />
        </h2>
        <p>
          <FormattedMessage {...m.deleted} />
        </p>
        <p>
          <FormattedMessage {...m.kept} />
        </p>
        <p>
          <FormattedMessage {...m.replayed} />
        </p>
        <p className="font-semibold text-danger">
          <FormattedMessage {...m.permanent} />
        </p>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (dialog.current?.open && confirmed)
              start({
                mode: 'replay',
                autoCommit: true,
                wipe: true,
                confirmSlug: slug,
              });
          }}
        >
          <label className="block font-medium">
            <FormattedMessage
              {...m.typeSlug}
              values={{
                slug: (
                  <bdi className="font-bold" data-i18n-exempt>
                    {org.slug}
                  </bdi>
                ),
              }}
            />
            <input
              className={inputClass}
              value={slug}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={readOnly || busy}
              onChange={(event) => {
                setSlug(event.target.value);
                clear();
              }}
            />
          </label>
          <CommandError failure={failure} />
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="outline" onClick={() => dialog.current?.close()}>
              <FormattedMessage {...m.cancel} />
            </Button>
            <CommandButton type="submit" disabled={!confirmed}>
              <FormattedMessage {...m.wipe} />
            </CommandButton>
          </div>
        </form>
      </dialog>
    </>
  );
}

function HistoryEntry({
  run,
  detail,
  error,
}: {
  run: RunSummary;
  detail: Run | null | undefined;
  error: boolean;
}) {
  const org = useOrg();
  const totals = Object.values(detail?.counts.entities ?? {}).reduce(
    (sum, counts) => ({
      created: sum.created + counts.created,
      updated: sum.updated + counts.updated,
      unchanged: sum.unchanged + counts.unchanged,
    }),
    { created: 0, updated: 0, unchanged: 0 },
  );
  return (
    <li className="space-y-2 border-b border-line/25 py-4 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">
          <Link
            className="inline-flex min-h-(--tactus-min-target) flex-wrap items-center gap-2 text-accent underline underline-offset-4"
            to="/o/$orgSlug/admin/import/runs/$runId"
            params={{ orgSlug: org.slug, runId: run.id }}
          >
            <FormattedMessage {...m[run.status]} />
            <span className="sr-only">
              <Timestamp value={run.startedAt} />
            </span>
          </Link>
        </h2>
        <span className="rounded-md bg-surface px-3 py-1 text-sm font-medium">
          <FormattedMessage {...m[run.mode]} />
        </span>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted">
        <p>
          <FormattedMessage
            {...m.started}
            values={{ time: <Timestamp value={run.startedAt} /> }}
          />
        </p>
        {run.finishedAt && (
          <p>
            <FormattedMessage
              {...m.finished}
              values={{ time: <Timestamp value={run.finishedAt} /> }}
            />
          </p>
        )}
        <p>
          <FormattedMessage
            {...(run.wipedAt ? m.wiped : run.wipe ? m.wipeRequested : m.noWipe)}
          />
        </p>
      </div>
      {error ? (
        <p>
          <FormattedMessage {...m.noCounts} />
        </p>
      ) : (
        detail?.status === run.status &&
        (run.status === 'committed' ? (
          <p>
            <FormattedMessage {...m.totals} values={totals} />
          </p>
        ) : (
          run.status === 'awaiting_review' && (
            <p>
              <FormattedMessage
                {...m.pending}
                values={{ count: pendingCount(detail) }}
              />
            </p>
          )
        ))
      )}
    </li>
  );
}

const pageSize = 8;
export function History() {
  const org = useOrg();
  const api = useApi();
  const { data: summaries, error } = useQuery(runsQuery(api, org.id));
  const [limit, setLimit] = useState(pageSize);
  const visible = summaries?.slice(0, limit) ?? [];
  const details = useQueries({
    queries: visible.map((summary) => ({
      ...runQuery(api, org.id, summary),
      enabled: isActive(summary) || summary.status === 'committed',
    })),
  });
  if (error) return <PageError error={error} />;
  if (!summaries) return <Loading />;
  // Polls advance active rows. Once the list reports a terminal state it
  // can stop polling, leaving an older detail in the cache indefinitely.
  const runs = summaries.map((summary, i) =>
    isActive(summary) ? (details[i]?.data ?? summary) : summary,
  );
  return (
    <Frame page="history">
      {runs.length === 0 ? (
        <p>
          <FormattedMessage {...m.noHistory} />
        </p>
      ) : (
        <ol>
          {runs.slice(0, limit).map((run, i) => (
            <HistoryEntry
              key={run.id}
              run={run}
              detail={details[i]?.data}
              error={!!details[i]?.error}
            />
          ))}
        </ol>
      )}
      {limit < runs.length && (
        <Button
          variant="outline"
          onClick={() => {
            setLimit(limit + pageSize);
          }}
        >
          <FormattedMessage {...m.more} />
        </Button>
      )}
      {org.status === 'evaluation' && runs.some(requiresWipe) && (
        <Wipe active={runs.some(isActive)} />
      )}
    </Frame>
  );
}
