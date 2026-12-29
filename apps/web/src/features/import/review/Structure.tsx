import { Temporal } from '@tactus/clock';
import { importParentColor } from '@tactus/domain/import-wizard';
import { FormattedMessage, useIntl } from 'react-intl';
import { schedule } from '../../../schedule/messages.ts';
import { formatPlainDate } from '../../../format/index.ts';
import type { Decision, ReviewItem } from '../queries.ts';
import { AlsoApplied, Data, useEditor } from './ReviewCard.tsx';
import { ReviewItemEditor } from './ReviewItemEditor.tsx';
import { r } from './messages.ts';

type Part = Extract<Decision, { kind: 'structure.voice_part' }>['value'];
type Section = Extract<Part, { action: 'section' }>;

export function Swatch({ color }: { color: string }) {
  return (
    <span
      aria-hidden="true"
      className="me-2 inline-block size-3 rounded-full border border-line/50"
      style={{ backgroundColor: color }}
    />
  );
}

function SectionTree({ items }: { items: ReviewItem[] }) {
  const { drafts } = useEditor();
  const leaves = new Map<string, Section>();
  for (const item of items) {
    const choice = drafts.get(item) ?? item.decidedValue ?? item.defaultValue;
    if (
      choice.kind !== 'structure.voice_part' ||
      choice.value.action !== 'section'
    )
      continue;
    const part = choice.value;
    if (!leaves.has(part.name) || item.decidedValue || drafts.has(item))
      leaves.set(part.name, part);
  }
  const groups = Map.groupBy(
    leaves.values(),
    (part) => part.parent || undefined,
  );
  function leaf(part: Section) {
    return (
      <li key={part.name}>
        <Swatch color={part.color} />
        <Data>{part.name}</Data>
      </li>
    );
  }
  return (
    <section className="space-y-3 rounded-lg bg-surface p-4 text-sm lg:sticky lg:top-4">
      <h3 className="font-semibold">
        <FormattedMessage {...r.tree} />
      </h3>
      <ol className="space-y-2">
        {[...groups]
          .filter(([name]) => name)
          .map(
            ([parent, parts], index) =>
              parent && (
                <li key={parent}>
                  <span className="font-semibold">
                    <Swatch color={importParentColor(parent, index)} />
                    <Data>{parent}</Data>
                  </span>
                  <ol className="ms-2 mt-1 space-y-1 border-s border-line/50 ps-3">
                    {parts.map(leaf)}
                  </ol>
                </li>
              ),
          )}
        {groups.get(undefined)?.map(leaf)}
      </ol>
    </section>
  );
}

export function Period({
  startsOn,
  endsOn,
}: {
  startsOn: string;
  endsOn: string;
}) {
  const { locale } = useIntl();
  const format = (value: string) =>
    formatPlainDate(Temporal.PlainDate.from(value), { locale });
  return (
    <Data>
      {startsOn === endsOn ? (
        format(startsOn)
      ) : (
        <FormattedMessage
          {...schedule.period}
          values={{ from: format(startsOn), to: format(endsOn) }}
        />
      )}
    </Data>
  );
}

function editors(items: ReviewItem[]) {
  return items.map((item) => <ReviewItemEditor key={item.id} item={item} />);
}

export function Structure({ items }: { items: ReviewItem[] }) {
  const voices = items.filter((item) => item.kind === 'structure.voice_part');
  const calendar = items.filter(
    (item) =>
      item.kind === 'structure.season' ||
      item.kind === 'structure.season_start',
  );
  const seasons = calendar.map((item) => ({
    item,
    choice: item.decidedValue ?? item.defaultValue,
  }));
  const rest = items.filter(
    (item) => item.kind !== 'structure.voice_part' && !calendar.includes(item),
  );
  return (
    <>
      {voices.length > 0 && (
        <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,0.5fr)]">
          <SectionTree items={voices} />
          <div className="min-w-0 space-y-3 sm:col-start-1 sm:row-start-1">
            <AlsoApplied items={voices} render={editors} />
          </div>
        </div>
      )}
      {seasons.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-semibold">
            <FormattedMessage {...r.seasonTimeline} />
          </h3>
          <ol className="space-y-3 border-s-2 border-line/35 ps-3 text-sm">
            {seasons.map(
              ({ item, choice }) =>
                choice.kind === 'structure.season' && (
                  <li key={item.id}>
                    <span className="font-semibold">
                      <Data>{choice.value.name}</Data>
                    </span>
                    <p className="text-muted">
                      <Period {...choice.value} />
                    </p>
                  </li>
                ),
            )}
          </ol>
          <AlsoApplied items={calendar} render={editors} />
        </section>
      )}
      {rest.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-semibold">
            <FormattedMessage {...r.others} />
          </h3>
          <AlsoApplied items={rest} render={editors} />
        </section>
      )}
    </>
  );
}
