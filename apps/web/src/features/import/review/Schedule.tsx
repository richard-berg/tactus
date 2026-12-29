import { useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { Button } from '../../../components/ui/button.tsx';
import type { ReviewItem } from '../queries.ts';
import { AlsoApplied, Data, Status } from './ReviewCard.tsx';
import { ReviewItemEditor } from './ReviewItemEditor.tsx';
import { Period, Swatch } from './Structure.tsx';
import { separator } from './model.ts';
import { r } from './messages.ts';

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
          const { endsOn } = proposal.value;
          const season = seasons.find(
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
                {season && (
                  <span className="font-medium">
                    <Data>{season.name}</Data>
                    {separator}
                  </span>
                )}
                <Period {...proposal.value} />
                {separator}
                <FormattedMessage
                  {...(choice.value.include
                    ? r[choice.value.kind]
                    : r.excluded)}
                />
              </p>
              {expanded && (
                <>
                  <p className="text-sm text-muted">
                    <FormattedMessage {...r.noEvents} />
                  </p>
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

function Types({ items }: { items: ReviewItem[] }) {
  const [selected, setSelected] = useState<string>();
  const current = items.find((item) => item.id === selected);
  return (
    <>
      <table className="w-full table-fixed text-start text-sm">
        <caption className="pb-2 text-start text-base font-semibold">
          <FormattedMessage {...r.eventTypes} />
        </caption>
        <thead className="bg-surface">
          <tr>
            {[r.name, r.productionRole, r.tracksAttendance, r.weight].map(
              (label) => (
                <th className="p-2 text-start" key={label.id}>
                  <FormattedMessage {...label} />
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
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
              <tr key={item.id} className="border-b border-line/35">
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
                <td className="p-2">
                  <FormattedMessage {...r[productionRole]} />
                </td>
                <td className="p-2">
                  <FormattedMessage {...(tracksAttendance ? r.yes : r.no)} />
                </td>
                <td className="p-2">
                  <Data>{defaultWeight}</Data>
                </td>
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
        const productions = part.filter(
          (item) => item.kind === 'schedule.production',
        );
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
