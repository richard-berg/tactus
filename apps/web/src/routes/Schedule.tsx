import { Temporal } from '@tactus/clock';
import { seasonTimeline } from '@tactus/domain/seasons';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { useApi } from '../app/context.ts';
import { useOrg } from '../org/index.ts';
import { DateRange, EventList, Loading, State } from '../schedule/Events.tsx';
import { schedule } from '../schedule/messages.ts';
import {
  seasonsQuery,
  productionsQuery,
  standaloneQuery,
  type Season,
  type Production,
} from '../schedule/queries.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';

function ProductionCard({ item }: { item: Production }) {
  const { slug: orgSlug, timeZone } = useOrg();
  const { span } = item;
  return (
    <Link
      to="/o/$orgSlug/productions/$productionId"
      params={{ orgSlug, productionId: item.id }}
      className="flex h-full min-h-(--tactus-min-target) flex-col items-start gap-2 rounded-lg border border-line/25 bg-surface/60 p-5 wrap-anywhere hover:border-accent hover:bg-accent/5"
    >
      <State state={item.state} />
      <bdi data-i18n-exempt className="text-lg font-semibold">
        {item.name}
      </bdi>
      {span && (
        <DateRange
          from={Temporal.Instant.from(span.from)
            .toZonedDateTimeISO(timeZone)
            .toPlainDate()}
          to={Temporal.Instant.from(span.to)
            .subtract({ nanoseconds: 1 })
            .toZonedDateTimeISO(timeZone)
            .toPlainDate()}
        />
      )}
      <span className="mt-auto text-sm text-muted">
        <FormattedMessage
          {...schedule.count}
          values={{ count: item.eventCount }}
        />
      </span>
    </Link>
  );
}

function SeasonSchedule({ season }: { season: Season }) {
  const org = useOrg();
  const api = useApi();
  const productions = useQuery(productionsQuery(api, org.id, season.id));
  const standalone = useQuery(
    standaloneQuery(api, org.id, season, org.timeZone),
  );
  const error = productions.error ?? standalone.error;
  if (error) return <PageError error={error} />;
  if (!productions.data || !standalone.data) return <Loading />;
  const items = productions.data.items.toSorted((a, b) => {
    if (!a.span || !b.span) return Number(!a.span) - Number(!b.span);
    return Temporal.Instant.compare(a.span.from, b.span.from);
  });
  return (
    <>
      <h2 className="mb-3 text-xl font-semibold">
        <FormattedMessage {...schedule.productions} />
      </h2>
      {items.length ? (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-4">
          {items.map((item) => (
            <li key={item.id}>
              <ProductionCard item={item} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted">
          <FormattedMessage {...schedule.emptyProductions} />
        </p>
      )}
      <h2 className="mt-8 mb-3 text-xl font-semibold">
        <FormattedMessage {...schedule.other} />
      </h2>
      <EventList events={standalone.data} />
    </>
  );
}

export function Schedule() {
  const org = useOrg();
  const { seasonId } = useSearch({
    from: '/signedIn/o/$orgSlug/pages/schedule',
  });
  const [selected, select] = useState(seasonId);
  const { data, error } = useQuery(seasonsQuery(useApi(), org.id));
  if (error) return <PageError error={error} />;
  if (!data) return <Loading />;
  const { ordered, currentIndex } = seasonTimeline(
    data.items,
    Temporal.Instant.from(data.asOf),
    org.timeZone,
  );
  const season =
    ordered.find((s) => s.id === selected) ??
    ordered[Math.max(0, currentIndex)];
  return (
    <>
      <PageHeading org={org.name} />
      {season ? (
        <>
          <label className="my-6 block max-w-xs text-sm font-medium">
            <FormattedMessage {...schedule.season} />
            <select
              value={season.id}
              onChange={(e) => {
                select(e.target.value);
              }}
              className="mt-1 block min-h-(--tactus-min-target) w-full rounded-md border border-line bg-bg px-3 py-2 font-normal"
            >
              {ordered.toReversed().map((s) => (
                <option data-i18n-exempt key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <SeasonSchedule season={season} />
        </>
      ) : (
        <p className="mt-6">
          <FormattedMessage {...schedule.empty} />
        </p>
      )}
    </>
  );
}
