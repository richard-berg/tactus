import type { ReactNode } from 'react';
import { Temporal } from '@tactus/clock';
import { useQuery } from '@tanstack/react-query';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { formatInstant } from '../format/index.ts';
import { useOrg } from '../org/index.ts';
import { sectionGroups, type Grid } from '../rosters/groups.ts';
import { rosters } from '../rosters/messages.ts';
import { Loading } from '../schedule/Events.tsx';
import { schedule } from '../schedule/messages.ts';
import {
  attendanceQuery,
  type ProductionDetail,
  rosterQuery,
} from '../schedule/queries.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';
import { NotFoundPage } from './NotFoundPage.tsx';

type Value = Grid['valueDefs'][number];
type Cell = Grid['rows'][number]['cells'][number];
const responses = ['yes', 'no', 'maybe', 'partial', 'virtual'] as const;

// WCAG relative luminance. The higher of black and white contrast is always >= 4.5:1.
function ink(hex: string) {
  const channel = (i: number) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05)
    ? '#000000'
    : '#ffffff';
}

function Badge({ value }: { value: Value }) {
  const color = /^#[0-9a-f]{6}$/.test(value.color) ? value.color : '#ffffff';
  return (
    <abbr
      data-i18n-exempt
      title={value.name}
      style={{ backgroundColor: color, color: ink(color) }}
      className="inline-block rounded px-2 py-1 font-semibold no-underline"
    >
      <span aria-hidden="true">
        {Array.from(value.name).slice(0, 3).join('')}
      </span>
      <span className="sr-only">{value.name}</span>
    </abbr>
  );
}

function Marker({ value }: { value: NonNullable<Cell['rsvp']> }) {
  return (
    <span className="inline-block min-w-7 rounded-full border border-line/60 text-center font-semibold">
      <span aria-hidden="true">
        <FormattedMessage {...rosters.marker} values={{ value }} />
      </span>
      <span className="sr-only">
        <FormattedMessage {...rosters.rsvp} values={{ value }} />
      </span>
    </span>
  );
}
function Unmarked() {
  return (
    <span className="font-semibold text-warning">
      <FormattedMessage {...rosters.unmarked} />
    </span>
  );
}
function Legend({ values }: { values: Value[] }) {
  return (
    <section className="my-5 rounded-lg border border-line/25 p-4 text-sm">
      <h2 className="font-semibold">
        <FormattedMessage {...rosters.legend} />
      </h2>
      <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        {values.map((value) => (
          <li key={value.id} className="inline-flex items-center gap-2">
            <Badge value={value} />
            <bdi aria-hidden="true" data-i18n-exempt>
              {value.name}
            </bdi>
          </li>
        ))}
        <li>
          <Unmarked />
        </li>
      </ul>
      <ul className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {responses.map((value) => (
          <li key={value} className="inline-flex gap-2">
            <Marker value={value} />
            <span aria-hidden="true">
              <FormattedMessage {...rosters.rsvp} values={{ value }} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AttendancePage({
  production,
}: {
  production: ProductionDetail;
}) {
  const productionId = production.id;
  const org = useOrg(),
    api = useApi(),
    intl = useIntl();
  const roster = useQuery(rosterQuery(api, org.id, productionId));
  const { data, error } = useQuery(attendanceQuery(api, org.id, productionId));
  const failure = error ?? roster.error;
  if (failure) return <PageError error={failure} />;
  if (data === null || roster.data === null) return <NotFoundPage />;
  if (!data || !roster.data) return <Loading />;
  const { name, span } = production;
  const { asOf, events, valueDefs } = data;
  const observed = Temporal.Instant.from(asOf);
  const offAsOf = intl.formatMessage(rosters.offAsOf, {
    date: formatInstant(observed, {
      locale: intl.locale,
      timeZone: org.timeZone,
      style: 'dateTime',
    }),
  });
  const during =
    span &&
    Temporal.Instant.compare(asOf, span.from) >= 0 &&
    Temporal.Instant.compare(asOf, span.to) < 0;
  const values = new Map(valueDefs.map((v) => [v.id, v]));
  const groups = sectionGroups(roster.data.sections, data.rows, intl.locale);
  const columns = events.map((event) => {
    const date = Temporal.Instant.from(event.startsAt).toLocaleString(
      intl.locale,
      { timeZone: event.timeZone, month: 'short', day: 'numeric' },
    );
    return {
      ...event,
      date,
      label: date + ' ' + event.eventType.name,
      started: Temporal.Instant.compare(event.startsAt, asOf) <= 0,
    };
  });
  const byId = new Map(columns.map((c) => [c.id, c]));
  function renderCell(name: string, cell: Cell) {
    const event = byId.get(cell.eventId);
    if (!event) throw new Error('Missing attendance event');
    const off = cell.rosterCategory === 'off_roster';
    const cancelled = event.status === 'cancelled';
    const mark =
      event.started && event.eventType.tracksAttendance && !cancelled
        ? values.get(cell.attendanceValueId ?? '')
        : undefined;
    const leave = mark && cell.attendanceSource === 'leave';
    const answer = !cancelled && cell.rsvp;
    const details = [
      cancelled && intl.formatMessage(rosters.cancelled),
      mark?.name,
      leave && intl.formatMessage(rosters.leave),
      cell.unmarked && intl.formatMessage(rosters.unmarkedExpected),
      answer && intl.formatMessage(rosters.rsvp, { value: answer }),
      off && (event.started ? offAsOf : intl.formatMessage(rosters.muted)),
    ]
      .filter(Boolean)
      .join(', ');
    return (
      <td
        key={cell.eventId}
        data-i18n-exempt={mark && details === mark.name ? true : undefined}
        aria-label={
          details
            ? intl.formatMessage(rosters.cell, {
                name,
                event: event.label,
                details,
              })
            : undefined
        }
        className={
          'border-e border-b border-line/20 px-2 py-2 ' +
          (off ? 'bg-surface text-muted' : '')
        }
      >
        <div className="flex flex-wrap items-center justify-center gap-1">
          {cancelled && (
            <span aria-hidden="true">
              <FormattedMessage {...rosters.dash} />
            </span>
          )}
          {mark && <Badge value={mark} />}
          {leave && <FormattedMessage {...rosters.leave} />}
          {cell.unmarked && <Unmarked />}
          {answer && <Marker value={answer} />}
        </div>
      </td>
    );
  }
  function renderGroup({
    section,
    rows,
    children,
  }: (typeof groups)[number]): ReactNode[] {
    return [
      <tbody key={section?.id ?? 'none'}>
        <tr>
          <th
            className="bg-surface px-3 py-2 text-start text-accent"
            scope="colgroup"
            colSpan={columns.length + 1}
          >
            <span className="sticky start-3">
              {section ? (
                <bdi data-i18n-exempt>{section.name}</bdi>
              ) : (
                <FormattedMessage {...rosters.unassigned} />
              )}
            </span>
          </th>
        </tr>
        {rows.map((row) => (
          <tr key={row.orgPersonId}>
            <th
              scope="row"
              className="sticky start-0 border-e border-b border-line/30 bg-bg p-3 text-start font-medium"
            >
              <bdi data-i18n-exempt>{row.displayName}</bdi>
            </th>
            {row.cells.map((cell) => renderCell(row.displayName, cell))}
          </tr>
        ))}
      </tbody>,
      ...children.flatMap(renderGroup),
    ];
  }
  return (
    <>
      <PageHeading
        org={org.name}
        displayName={intl.formatMessage(rosters.attendanceTitle, {
          production: name,
        })}
      />
      {during && (
        <p className="mt-2 text-muted">
          <FormattedMessage {...rosters.upcoming} />
        </p>
      )}
      <div
        className="relative mt-5 max-h-[60dvh] overflow-auto [contain:inline-size] rounded-lg border border-line/40"
        role="region"
        tabIndex={0}
        aria-label={intl.formatMessage(rosters.attendance)}
      >
        <table className="w-full border-separate border-spacing-0 text-sm">
          <caption className="px-3 py-2 text-start text-muted">
            <FormattedMessage
              {...rosters.caption}
              values={{
                production: name,
                date: formatInstant(observed, {
                  locale: intl.locale,
                  timeZone: org.timeZone,
                  style: 'date',
                }),
              }}
            />
          </caption>
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky start-0 top-0 z-20 min-w-36 border-e border-b border-line/40 bg-bg p-3 text-start"
              >
                <FormattedMessage {...rosters.person} />
              </th>
              {columns.map((e) => (
                <th
                  scope="col"
                  key={e.id}
                  className="sticky top-0 z-10 min-w-36 border-e border-b border-line/40 bg-bg px-2 py-3"
                >
                  <span
                    className={e.status === 'cancelled' ? 'line-through' : ''}
                  >
                    <time
                      className="block"
                      data-i18n-exempt
                      dateTime={e.startsAt}
                    >
                      {e.date}
                    </time>
                    <bdi data-i18n-exempt className="font-normal">
                      {e.eventType.name}
                    </bdi>
                  </span>
                  {e.status === 'cancelled' && (
                    <span className="block text-muted">
                      <FormattedMessage
                        {...schedule.status}
                        values={{ status: e.status }}
                      />
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          {groups.flatMap(renderGroup)}
        </table>
      </div>
      <Legend values={valueDefs} />
    </>
  );
}
