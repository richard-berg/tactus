import { Temporal } from '@tactus/clock';
import { formatInstant } from '../format/index.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { orgQueryKey, useCan, useOrg } from '../org/index.ts';
import { reports as m } from '../reports/messages.ts';
import {
  pipelineQuery,
  pipelineSectionsOperation,
  ReportError,
  updatePipeline,
  type PipelineView,
} from '../reports/queries.ts';
import {
  People,
  RequestError,
  ScheduleLink,
  heading,
  panel,
  quiet,
} from '../reports/Report.tsx';
import { Loading } from '../schedule/Events.tsx';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';
import { CommandButton } from '../time-travel/CommandButton.tsx';

type Sections = PipelineView['sections'];

// As in the pipeline email, production dates use the organization zone.
// Individual rehearsal times use the event's own zone.
function Summary({ production }: { production: PipelineView['next'] }) {
  const { locale } = useIntl();
  const { timeZone } = useOrg();
  if (!production) return <FormattedMessage {...m.noProduction} />;
  return (
    <>
      <bdi data-i18n-exempt>{production.name}</bdi>
      <dl className="mt-2 text-sm font-normal text-muted">
        {(
          [
            [m.firstEvent, production.firstEventStartsAt],
            [m.performance, production.performanceStartsAt],
          ] as const
        ).map(
          ([label, instant]) =>
            instant && (
              <div
                key={label.id}
                className="flex flex-wrap justify-between gap-2"
              >
                <dt>
                  <FormattedMessage {...label} />
                </dt>
                <dd>
                  <time data-i18n-exempt dateTime={instant}>
                    {formatInstant(Temporal.Instant.from(instant), {
                      locale,
                      timeZone,
                      style: 'date',
                    })}
                  </time>
                </dd>
              </div>
            ),
        )}
      </dl>
    </>
  );
}

function Productions({ data }: { data: PipelineView }) {
  return (
    <dl className="grid rounded-lg bg-surface sm:grid-cols-2">
      {(['current', 'next'] as const).map((key) => (
        <div
          key={key}
          className={
            key === 'next'
              ? 'border-t border-line/25 p-5 sm:border-s sm:border-t-0'
              : 'p-5'
          }
        >
          <dt className={quiet}>
            <FormattedMessage {...m[key]} />
          </dt>
          <dd className="mt-1 font-semibold">
            <Summary production={data[key]} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Pipeline() {
  const org = useOrg();
  const intl = useIntl();
  const api = useApi();
  const client = useQueryClient();
  const admin = useCan('admin:write');
  const { data, error } = useQuery(pipelineQuery(api, org.id));
  const write = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: (next: 'install' | Sections) =>
      updatePipeline(api, org.id, next),
    onSuccess: () =>
      client.invalidateQueries({
        queryKey: orgQueryKey(org.id, 'reports', 'pipeline'),
      }),
  });
  const failure = error ?? write.error;
  if (
    failure instanceof ReportError &&
    failure.problem?.type.endsWith('/command-rejected') &&
    failure.problem.code === 'invalid_audience'
  )
    return (
      <div className="grid max-w-3xl gap-5">
        <PageHeading org={org.name} />
        <p className={panel} role="alert">
          {admin ? (
            <FormattedMessage
              {...m.pipelineInvalid}
              values={{
                operation: (
                  <code data-i18n-exempt className="wrap-anywhere">
                    {pipelineSectionsOperation}
                  </code>
                ),
              }}
            />
          ) : (
            <FormattedMessage {...m.pipelineInvalidAsk} />
          )}
        </p>
      </div>
    );
  if (error) return <PageError error={error} />;
  if (!data) return <Loading />;
  const { sections } = data;
  function move(index: number, offset: 1 | -1) {
    const current = sections[index];
    const adjacent = sections[index + offset];
    if (!current || !adjacent) return;
    write.mutate(sections.with(index, adjacent).with(index + offset, current));
  }
  return (
    <div className="grid max-w-5xl gap-5">
      <PageHeading org={org.name} />
      <Productions data={data} />
      {!data.next && <ScheduleLink />}
      {!sections.length && (
        <p>
          <FormattedMessage {...(admin ? m.pipelineEmpty : m.pipelineAsk)} />
        </p>
      )}
      {admin && (
        <div className="flex flex-wrap items-center gap-3">
          <CommandButton
            variant={sections.length ? 'outline' : 'default'}
            onClick={() => {
              write.mutate('install');
            }}
            disabled={write.isPending}
          >
            <FormattedMessage {...m.install} />
          </CommandButton>
          <p role="status" className={quiet}>
            {write.isSuccess && <FormattedMessage {...m.updated} />}
          </p>
          {write.error && <RequestError error={write.error} />}
        </div>
      )}
      <ol className="grid gap-4" aria-busy={write.isPending}>
        {sections.map((section, index) => (
          <li key={section.groupId} className={panel}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-line/20 pb-4">
              <div>
                <p
                  className={
                    section.emphasis === 'action'
                      ? 'text-sm font-semibold text-warning'
                      : quiet
                  }
                >
                  <FormattedMessage {...m[section.emphasis]} />
                </p>
                <h2 className={heading}>
                  <bdi data-i18n-exempt>{section.name}</bdi>
                  <span className="ms-3 inline-block rounded-md bg-surface px-2 py-1 text-sm tabular-nums">
                    {intl.formatNumber(section.members.length)}
                  </span>
                </h2>
              </div>
              {admin && (
                <div className="flex flex-wrap items-center gap-2">
                  <CommandButton
                    size="sm"
                    variant="outline"
                    disabled={write.isPending || index === 0}
                    aria-label={intl.formatMessage(m.upLabel, {
                      name: section.name,
                    })}
                    onClick={() => {
                      move(index, -1);
                    }}
                  >
                    <FormattedMessage {...m.up} />
                  </CommandButton>
                  <CommandButton
                    size="sm"
                    variant="outline"
                    disabled={write.isPending || index === sections.length - 1}
                    aria-label={intl.formatMessage(m.downLabel, {
                      name: section.name,
                    })}
                    onClick={() => {
                      move(index, 1);
                    }}
                  >
                    <FormattedMessage {...m.down} />
                  </CommandButton>
                </div>
              )}
            </div>
            <People people={section.members} />
          </li>
        ))}
      </ol>
    </div>
  );
}
