import type { ReactNode } from 'react';
import { Temporal } from '@tactus/clock';
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { formatInstant } from '../format/index.ts';
import { useOrg } from '../org/index.ts';
import { sectionGroups, type Roster } from '../rosters/groups.ts';
import { rosters } from '../rosters/messages.ts';
import { Loading } from '../schedule/Events.tsx';
import {
  productionQuery,
  rosterQuery,
  type EventSummary,
} from '../schedule/queries.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';
import { NotFoundPage } from './NotFoundPage.tsx';

type Entry = Roster['entries'][number];
function Groups({
  rows,
  roster,
  events,
}: {
  rows: Entry[];
  roster: Roster;
  events: EventSummary[];
}) {
  const { locale } = useIntl();
  const states = new Map(roster.stateDefs.map((s) => [s.id, s]));
  const groups = sectionGroups(roster.sections, rows, locale);
  function group({
    section,
    rows,
    children,
  }: (typeof groups)[number]): ReactNode {
    const Heading = section?.parentSectionId ? 'h3' : 'h2';
    return (
      <section
        key={section?.id ?? 'none'}
        className={
          Heading === 'h2'
            ? 'rounded-lg border border-line/30 px-4 pb-3'
            : 'pt-2'
        }
      >
        <Heading
          className={
            Heading === 'h2'
              ? 'border-b border-line/25 py-3 text-xl font-semibold'
              : 'font-semibold text-accent'
          }
        >
          {section ? (
            <bdi data-i18n-exempt>{section.name}</bdi>
          ) : (
            <FormattedMessage {...rosters.unassigned} />
          )}
        </Heading>
        {rows.length > 0 && (
          <ul className="divide-y divide-line/20">
            {rows.map((entry) => {
              const state = states.get(entry.stateDefId ?? '');
              const changes = entry.eventOverrides;
              return (
                <li key={entry.orgPersonId} className="py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <bdi data-i18n-exempt>{entry.displayName}</bdi>
                    <span className="inline-flex items-center gap-2 rounded-full border border-line/30 bg-surface px-3 py-0.5 text-sm">
                      {state ? (
                        <>
                          <span
                            aria-hidden="true"
                            className="size-3 shrink-0 rounded-full"
                            style={{ backgroundColor: state.color }}
                          />
                          <bdi data-i18n-exempt>{state.name}</bdi>
                        </>
                      ) : (
                        <FormattedMessage {...rosters.datesOnly} />
                      )}
                    </span>
                  </div>
                  {entry.sectionSource === 'override' && (
                    <p className="text-sm text-muted">
                      <FormattedMessage {...rosters.changed} />
                    </p>
                  )}
                  {changes.length > 0 && (
                    <details className="text-sm">
                      <summary className="min-h-(--tactus-min-target) cursor-pointer py-2 text-accent">
                        <FormattedMessage
                          {...rosters.different}
                          values={{ count: changes.length }}
                        />
                      </summary>
                      <ul>
                        {events
                          .filter((e) =>
                            changes.some((o) => o.eventId === e.id),
                          )
                          .map((e) => (
                            <li key={e.id} data-i18n-exempt>
                              <FormattedMessage
                                {...rosters.date}
                                values={{
                                  date: formatInstant(
                                    Temporal.Instant.from(e.startsAt),
                                    {
                                      locale,
                                      timeZone: e.timeZone,
                                      style: 'date',
                                    },
                                  ),
                                  event: e.title,
                                }}
                              />
                            </li>
                          ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {children.map(group)}
      </section>
    );
  }
  return (
    <div className="grid items-start gap-5 md:grid-cols-2">
      {groups.map(group)}
    </div>
  );
}

export function RosterPage() {
  const { productionId } = useParams({
    from: '/signedIn/o/$orgSlug/pages/productions/$productionId/roster',
  });
  const org = useOrg(),
    api = useApi(),
    intl = useIntl();
  const production = useQuery(productionQuery(api, org.id, productionId));
  const { data, error } = useQuery(rosterQuery(api, org.id, productionId));
  if (error || production.error)
    return <PageError error={error ?? production.error} />;
  if (data === null || production.data === null) return <NotFoundPage />;
  if (!data || !production.data) return <Loading />;
  const states = new Map(data.stateDefs.map((s) => [s.id, s.category]));
  const category = (row: Entry) => states.get(row.stateDefId ?? '');
  const off = data.entries.filter((e) => category(e) === 'off_roster');
  const current = data.entries.filter((e) => category(e) !== 'off_roster');
  const counts = {
    on: current.filter((e) => category(e) === 'on_roster').length,
    candidates: current.filter((e) => category(e) === 'candidate').length,
    off: off.length,
  };
  return (
    <>
      <PageHeading
        org={org.name}
        displayName={intl.formatMessage(rosters.rosterTitle, {
          production: production.data.name,
        })}
      />
      <p className="mt-2 mb-6 text-muted">
        <FormattedMessage {...rosters.summary} values={counts} />
      </p>
      <Groups roster={data} rows={current} events={production.data.events} />
      <details className="mt-5 border-t border-line/30">
        <summary className="min-h-(--tactus-min-target) cursor-pointer py-4 font-semibold">
          <FormattedMessage {...rosters.off} values={{ count: off.length }} />
        </summary>
        <Groups roster={data} rows={off} events={production.data.events} />
      </details>
    </>
  );
}
