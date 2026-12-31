import { useState, type ReactNode } from 'react';
import { FormattedMessage, type MessageDescriptor } from 'react-intl';
import { Button } from '../../../components/ui/button.tsx';
import { schedule } from '../../../schedule/messages.ts';
import type { ReviewItem } from '../queries.ts';
import { AlsoApplied, Data, Period, Status } from './ReviewCard.tsx';
import { ReviewItemEditor } from './ReviewItemEditor.tsx';
import { Swatch } from './Structure.tsx';
import { separator } from './model.ts';
import { r } from './messages.ts';

type Production = Extract<
  ReviewItem['proposal'],
  { kind: 'schedule.production' }
>['value'];

function startsOn(item: ReviewItem) {
  return item.proposal.kind === 'schedule.production'
    ? item.proposal.value.startsOn
    : '';
}

function Events({ events }: { events: Production['events'] }) {
  if (!events?.length)
    return (
      <p className="text-sm text-muted">
        <FormattedMessage {...(events ? r.noAssignedEvents : r.noEvents)} />
      </p>
    );
  return (
    <table className="w-full text-start text-sm">
      <caption className="pb-2 text-start font-semibold">
        <FormattedMessage
          {...r.productionEvents}
          values={{ count: events.length }}
        />
      </caption>
      <thead className="bg-surface @max-xl/editor:sr-only">
        <tr>
          {[r.eventTitle, r.eventDate, r.eventType, r.weight].map((label) => (
            <th scope="col" className="p-2 text-start" key={label.id}>
              <FormattedMessage {...label} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="@max-xl/editor:block">
        {events
          .toSorted((a, b) => a.date.localeCompare(b.date))
          .map(({ date, title, type, weight }, index) => (
            <tr
              key={index}
              className="border-b border-line/35 @max-xl/editor:grid @max-xl/editor:pb-2"
            >
              <th scope="row" className="p-2 text-start">
                <Data>{title}</Data>
              </th>
              <TypeCell label={r.eventDate}>
                <time dateTime={date}>
                  <Period startsOn={date} endsOn={date} />
                </time>
              </TypeCell>
              <TypeCell label={r.eventType}>
                <Data>{type}</Data>
              </TypeCell>
              <TypeCell label={r.weight}>
                <Data>{weight}</Data>
              </TypeCell>
            </tr>
          ))}
      </tbody>
    </table>
  );
}

function Timeline({ items, all }: { items: ReviewItem[]; all: ReviewItem[] }) {
  const [selected, setSelected] = useState<string>();
  const seasons = all.flatMap((item) => {
    const choice = item.decidedValue ?? item.defaultValue;
    return choice.kind === 'structure.season' ? [choice.value] : [];
  });
  return (
    <section className="space-y-3">
      <h3 className="font-semibold">
        <FormattedMessage {...r.productions} />
      </h3>
      <ol className="space-y-3 border-s-2 border-line/35 ps-3">
        {items.map((item) => {
          const choice = item.decidedValue ?? item.defaultValue;
          const { proposal } = item;
          if (
            proposal.kind !== 'schedule.production' ||
            choice.kind !== 'schedule.production'
          )
            return null;
          const { endsOn, season, events } = proposal.value;
          // Older previews only give date context. A board year can assign
          // a different season, so only label it as assigned when supplied.
          const endSeason =
            !season &&
            seasons.find(
              (value) => value.startsOn <= endsOn && value.endsOn >= endsOn,
            );
          const expanded = selected === item.id;
          return (
            <li key={item.id} className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  variant="link"
                  size="sm"
                  className="px-0 text-start text-base font-semibold"
                  aria-expanded={expanded}
                  onClick={() => {
                    setSelected(expanded ? undefined : item.id);
                  }}
                >
                  <Data>{choice.value.name}</Data>
                </Button>
                <Status item={item} />
              </div>
              <p className="text-sm">
                <Period {...proposal.value} />
                {season && (
                  <span className="font-medium">
                    {separator}
                    <FormattedMessage
                      {...r.assignedSeason}
                      values={{ season: <Data>{season}</Data> }}
                    />
                  </span>
                )}
                {endSeason && (
                  <span className="font-medium">
                    {separator}
                    <FormattedMessage
                      {...r.endSeason}
                      values={{ season: <Data>{endSeason.name}</Data> }}
                    />
                  </span>
                )}
                {separator}
                <FormattedMessage
                  {...(choice.value.include
                    ? r[choice.value.kind]
                    : r.excluded)}
                />
                {events && !expanded && (
                  <>
                    {separator}
                    <FormattedMessage
                      {...schedule.count}
                      values={{ count: events.length }}
                    />
                  </>
                )}
              </p>
              {expanded && (
                <>
                  <Events events={events} />
                  <p className="text-sm text-muted">
                    <FormattedMessage {...r.cycleHelp} />
                  </p>
                  <ReviewItemEditor item={item} />
                </>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function TypeCell({
  label,
  children,
}: {
  label: MessageDescriptor;
  children: ReactNode;
}) {
  return (
    <td className="p-2 @max-xl/editor:flex @max-xl/editor:justify-between @max-xl/editor:gap-3 @max-xl/editor:py-1">
      <span aria-hidden="true" className="font-medium @xl/editor:hidden">
        <FormattedMessage {...label} />
      </span>
      {children}
    </td>
  );
}

function Types({ items }: { items: ReviewItem[] }) {
  const [selected, setSelected] = useState<string>();
  const current = items.find((item) => item.id === selected);
  return (
    <>
      <table className="w-full text-start text-sm">
        <caption className="pb-2 text-start text-base font-semibold">
          <FormattedMessage {...r.eventTypes} />
        </caption>
        <thead className="bg-surface @max-xl/editor:sr-only">
          <tr>
            {[r.name, r.productionRole, r.tracksAttendance, r.weight].map(
              (label) => (
                <th scope="col" className="p-2 text-start" key={label.id}>
                  <FormattedMessage {...label} />
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody className="@max-xl/editor:block">
          {items.map((item) => {
            const choice = item.decidedValue ?? item.defaultValue;
            if (choice.kind !== 'schedule.event_type') return null;
            const {
              name,
              color,
              productionRole,
              tracksAttendance,
              defaultWeight,
            } = choice.value;
            return (
              <tr
                key={item.id}
                className="border-b border-line/35 @max-xl/editor:grid @max-xl/editor:pb-2"
              >
                <th scope="row" className="p-2 text-start">
                  <Button
                    variant="link"
                    className="max-w-full px-0 text-start"
                    size="sm"
                    aria-expanded={item === current}
                    onClick={() => {
                      setSelected(item === current ? undefined : item.id);
                    }}
                  >
                    <span>
                      <Swatch color={color} />
                      <Data>{name}</Data>
                    </span>
                  </Button>
                  <Status item={item} />
                </th>
                <TypeCell label={r.productionRole}>
                  <FormattedMessage {...r[productionRole]} />
                </TypeCell>
                <TypeCell label={r.tracksAttendance}>
                  <FormattedMessage {...(tracksAttendance ? r.yes : r.no)} />
                </TypeCell>
                <TypeCell label={r.weight}>
                  <Data>{defaultWeight}</Data>
                </TypeCell>
              </tr>
            );
          })}
        </tbody>
      </table>
      {current && <ReviewItemEditor key={current.id} item={current} />}
    </>
  );
}

export function Schedule({
  items,
  all,
}: {
  items: ReviewItem[];
  all: ReviewItem[];
}) {
  return (
    <AlsoApplied
      items={items}
      render={(part) => {
        const types = part.filter(
          (item) => item.kind === 'schedule.event_type',
        );
        const productions = part
          .filter((item) => item.kind === 'schedule.production')
          .sort((a, b) => startsOn(a).localeCompare(startsOn(b)));
        return (
          <>
            {productions.length > 0 && (
              <Timeline items={productions} all={all} />
            )}
            {types.length > 0 && <Types items={types} />}
            {part
              .filter(
                (item) =>
                  item.kind !== 'schedule.production' &&
                  item.kind !== 'schedule.event_type',
              )
              .map((item) => (
                <ReviewItemEditor key={item.id} item={item} />
              ))}
          </>
        );
      }}
    />
  );
}
