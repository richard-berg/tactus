import { useQuery } from '@tanstack/react-query';
import { useSearch } from '@tanstack/react-router';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { useOrg } from '../org/index.ts';
import { reports as m } from '../reports/messages.ts';
import { dashboardQuery } from '../reports/queries.ts';
import {
  AttendanceReport,
  Breakdown,
  EventHeading,
  People,
  RequestError,
  heading,
  panel,
  quiet,
} from '../reports/Report.tsx';
import { Loading } from '../schedule/Events.tsx';

const statuses = [
  'confirmed',
  'maybe',
  'absent',
  'excused',
  'not_marked',
] as const;
const lists = [
  'notMarked',
  'maybe',
  'absent',
  'excused',
  'partial',
  'virtual',
] as const;

function Dashboard({ eventId }: { eventId: string }) {
  const intl = useIntl();
  const { data, error } = useQuery(
    dashboardQuery(useApi(), useOrg().id, eventId),
  );
  if (error) return <RequestError error={error} />;
  if (!data) return <Loading />;
  const columns = statuses.map((key) => ({
    key,
    label: intl.formatMessage(key === 'not_marked' ? m.notMarked : m[key]),
  }));
  return (
    <>
      <EventHeading event={data.event} />
      <section className="grid min-w-0 gap-3">
        <h2 className={heading}>
          <FormattedMessage {...m.expected} />
        </h2>
        {data.rows.length ? (
          <>
            <Breakdown
              title={intl.formatMessage(m.expected)}
              sections={data.sections}
              columns={columns}
              rows={data.rows.map(({ sectionId, counts }) => ({
                sectionId,
                values: statuses.map((key) => counts[key]),
              }))}
              totals={statuses.map((key) => data.totals[key])}
            />
            <p className={quiet}>
              <FormattedMessage {...m.confirmedHint} />
            </p>
          </>
        ) : (
          <p className={quiet}>
            <FormattedMessage {...m.noPeople} />
          </p>
        )}
      </section>
      <section>
        <h2 className={heading}>
          <FormattedMessage {...m.responses} />
        </h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          {lists.map((key) => (
            <div key={key} className={panel}>
              <h3 className="mb-3 flex items-center justify-between gap-3 font-medium">
                <FormattedMessage {...m[key]} />
                <span className="rounded-md bg-surface px-3 py-1 tabular-nums">
                  {intl.formatNumber(data.lists[key].length)}
                </span>
              </h3>
              <People people={data.lists[key]} sections={data.sections} />
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

export function PreRehearsal() {
  const { event } = useSearch({
    from: '/signedIn/o/$orgSlug/pages/reports/pre-rehearsal',
  });
  return (
    <AttendanceReport period="upcoming" event={event}>
      {(eventId) => <Dashboard eventId={eventId} />}
    </AttendanceReport>
  );
}
