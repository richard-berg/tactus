import { Temporal } from '@tactus/clock';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Fragment, type ReactNode } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { z } from 'zod';
import { useApi } from '../app/context.ts';
import { ProblemNotice } from '../components/ProblemNotice.tsx';
import { formatInstant, formatNumber } from '../format/index.ts';
import { useCan, useOrg } from '../org/index.ts';
import { NotFoundPage } from '../routes/NotFoundPage.tsx';
import { Loading } from '../schedule/Events.tsx';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';
import { versions } from './version-messages.ts';
import { policy, reports as m } from './messages.ts';
import {
  choicesQuery,
  ReportError,
  type Dashboard,
  type EventChoice,
  type Period,
} from './queries.ts';

export const inputStyle =
  'mt-1 block min-h-(--tactus-min-target) min-w-0 w-full rounded-md border border-line bg-bg px-3 py-2 font-normal text-fg disabled:opacity-70 aria-invalid:border-danger';
export const panel = 'min-w-0 rounded-lg border border-line/25 p-4 sm:p-5';
export const heading = 'text-lg font-semibold tracking-tight';
export const quiet = 'text-sm text-muted';
export const linkStyle =
  'inline-flex min-h-(--tactus-min-target) items-center text-accent underline underline-offset-4';

export function RequestError({ error }: { error: unknown }) {
  if (error instanceof ReportError && error.problem)
    return (
      <div role="alert">
        <ProblemNotice problem={error.problem} />
      </div>
    );
  return <PageError error={error} />;
}

export function PreviewError({ error }: { error: unknown }) {
  const code = error instanceof ReportError ? error.problem?.code : undefined;
  const message =
    code === 'policy_period_mismatch'
      ? versions.periodMismatch
      : code === 'policy_scope_changed'
        ? versions.scopeChanged
        : code === 'thresholds_not_increasing'
          ? policy.order
          : undefined;
  return message ? (
    <p role="alert" className="text-danger">
      <FormattedMessage {...message} />
    </p>
  ) : (
    <RequestError error={error} />
  );
}

export function ScheduleLink() {
  const { slug: orgSlug } = useOrg();
  return useCan('schedule:read') ? (
    <Link className={linkStyle} to="/o/$orgSlug/schedule" params={{ orgSlug }}>
      <FormattedMessage {...m.schedule} />
    </Link>
  ) : null;
}

export function EventPicker({
  items,
  eventId,
  period,
  onSelect,
}: {
  onSelect?: (id: string) => void;
  items: EventChoice[];
  eventId: string;
  period: Period;
}) {
  const intl = useIntl();
  const navigate = useNavigate();
  const { slug: orgSlug } = useOrg();
  return (
    <label className="block min-w-0 text-sm font-medium">
      <FormattedMessage {...m.event} />
      <select
        className={inputStyle}
        value={eventId}
        onChange={(e) => {
          if (onSelect) {
            onSelect(e.target.value);
            return;
          }
          void navigate({
            to:
              period === 'past'
                ? '/o/$orgSlug/reports/debrief'
                : '/o/$orgSlug/reports/pre-rehearsal',
            params: { orgSlug },
            search: { event: e.target.value },
          });
        }}
      >
        {!items.some((item) => item.id === eventId) && (
          <option value={eventId} disabled>
            {intl.formatMessage(m.selected)}
          </option>
        )}
        {items.map((item) => (
          <option key={item.id} value={item.id} data-i18n-exempt>
            {intl.formatMessage(m.eventOption, {
              date: formatInstant(Temporal.Instant.from(item.startsAt), {
                locale: intl.locale,
                timeZone: item.timeZone,
                style: 'dateTime',
              }),
              title: item.title,
              production: item.productionName,
            })}
          </option>
        ))}
      </select>
    </label>
  );
}

export function AttendanceReport({
  period,
  event,
  children,
}: {
  period: Period;
  event: string | undefined;
  children: (eventId: string) => ReactNode;
}) {
  const org = useOrg();
  const { data, error } = useQuery(choicesQuery(useApi(), org.id, period));
  if (error) return <PageError error={error} />;
  if (!data) return <Loading />;
  if (event !== undefined && !z.uuid().safeParse(event).success)
    return <NotFoundPage />;
  const eventId = event?.toLowerCase() ?? data[0]?.id;
  return (
    <div className="grid max-w-5xl gap-6">
      <PageHeading org={org.name} />
      {eventId ? (
        <>
          {data.length > 0 && (
            <EventPicker items={data} eventId={eventId} period={period} />
          )}
          <Fragment key={eventId}>{children(eventId)}</Fragment>
        </>
      ) : (
        <div className={panel}>
          <p>
            <FormattedMessage
              {...(period === 'past' ? m.noPast : m.noUpcoming)}
            />
          </p>
          <ScheduleLink />
        </div>
      )}
    </div>
  );
}

export function EventHeading({
  event,
  children,
}: {
  event: Pick<
    EventChoice,
    'title' | 'productionName' | 'timeZone' | 'startsAt'
  >;
  children?: ReactNode;
}) {
  const { locale } = useIntl();
  return (
    <header className="border-s-4 border-accent ps-4">
      <p className="text-sm font-medium text-accent">
        <bdi data-i18n-exempt>{event.productionName}</bdi>
      </p>
      <h2 className="my-1 text-xl font-semibold">
        <bdi data-i18n-exempt>{event.title}</bdi>
      </h2>
      <p className={quiet}>
        <time dateTime={event.startsAt} data-i18n-exempt>
          <FormattedMessage
            {...m.eventStart}
            values={{
              date: formatInstant(Temporal.Instant.from(event.startsAt), {
                locale,
                timeZone: event.timeZone,
                style: 'dateTime',
              }),
              zone: event.timeZone,
            }}
          />
        </time>
      </p>
      {children}
    </header>
  );
}

type Sections = Dashboard['sections'];
type Person = Dashboard['lists']['absent'][number];

function Section({ section }: { section: Sections[number] | undefined }) {
  if (!section) return null;
  return (
    <span className="inline-flex items-center gap-2">
      {section.color && (
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          className="size-3.5 shrink-0"
        >
          <circle
            cx="8"
            cy="8"
            r="7"
            stroke="currentColor"
            strokeOpacity="0.35"
            fill={section.color}
          />
        </svg>
      )}
      <bdi data-i18n-exempt>{section.name}</bdi>
    </span>
  );
}

export function Name({
  person,
  sections,
}: {
  person: Person;
  sections?: Sections;
}) {
  const org = useOrg();
  const name = <bdi data-i18n-exempt>{person.displayName}</bdi>;
  return (
    <div className="grid gap-1">
      {useCan('people:read') ? (
        <Link
          className="w-fit font-medium text-accent underline-offset-4 hover:underline"
          to="/o/$orgSlug/people/$orgPersonId"
          params={{ orgSlug: org.slug, orgPersonId: person.orgPersonId }}
        >
          {name}
        </Link>
      ) : (
        <strong>{name}</strong>
      )}
      {sections && (
        <span className={quiet}>
          <Section
            section={sections.find((s) => s.sectionId === person.sectionId)}
          />
        </span>
      )}
    </div>
  );
}

export function People({
  people,
  sections,
}: {
  people: Person[];
  sections?: Sections;
}) {
  return people.length > 0 ? (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,12rem),1fr))] gap-3">
      {people.map((person) => (
        <li key={person.orgPersonId}>
          <Name person={person} {...(sections && { sections })} />
        </li>
      ))}
    </ul>
  ) : (
    <p className={quiet}>
      <FormattedMessage {...m.nobody} />
    </p>
  );
}

// Keep section names and totals beside their values as the table reflows.
// Columns and counts come directly from the response, including custom flags.
export function Breakdown({
  title,
  sections,
  columns,
  rows,
  totals,
}: {
  title: string;
  sections: Sections;
  columns: { key: string; label: string; data?: boolean }[];
  rows: { sectionId: string | null; values: number[] }[];
  totals: number[];
}) {
  const { locale } = useIntl();
  function columnLabel(column: (typeof columns)[number]) {
    return column.data ? (
      <bdi data-i18n-exempt>{column.label}</bdi>
    ) : (
      column.label
    );
  }
  function row(name: ReactNode, values: number[], key: string | null) {
    return (
      <tr
        key={key}
        className="grid grid-cols-2 gap-2 border-t border-line/20 p-4 first:border-0 md:table-row md:p-0"
      >
        <th
          scope="row"
          className="col-span-full text-start font-medium md:px-4 md:py-3"
        >
          {name}
        </th>
        {columns.map((column, index) => (
          <td
            key={column.key}
            className="tabular-nums md:px-4 md:py-3 md:text-end"
          >
            <span aria-hidden="true" className="block text-muted md:hidden">
              {columnLabel(column)}
            </span>
            <span>{formatNumber(values[index] ?? 0, { locale })}</span>
          </td>
        ))}
      </tr>
    );
  }
  return (
    <div className="min-w-0 overflow-x-auto rounded-lg border border-line/25">
      <table className="block w-full text-sm md:table" aria-label={title}>
        <thead className="bg-surface text-muted max-md:sr-only">
          <tr>
            <th className="px-4 py-3 text-start font-medium" scope="col">
              <FormattedMessage {...m.section} />
            </th>
            {columns.map((column) => (
              <th
                scope="col"
                key={column.key}
                className="px-4 py-3 text-end font-medium"
              >
                {columnLabel(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="block md:table-row-group">
          {rows.map((r) =>
            row(
              <Section
                section={sections.find((s) => s.sectionId === r.sectionId)}
              />,
              r.values,
              r.sectionId,
            ),
          )}
        </tbody>
        <tfoot className="block border-t border-line/30 bg-accent/5 font-semibold md:table-footer-group">
          {row(<FormattedMessage {...m.total} />, totals, 'total')}
        </tfoot>
      </table>
    </div>
  );
}
