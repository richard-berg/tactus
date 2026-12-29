import { Temporal } from '@tactus/clock';
import { Threshold } from '@tactus/domain/attendance-policy-settings';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { Button } from '../components/ui/button.tsx';
import { formatInstant, formatNumber } from '../format/index.ts';
import { useCan, useOrg } from '../org/index.ts';
import { reports as m, policy } from '../reports/messages.ts';
import {
  AttendanceReport,
  Breakdown,
  EventHeading,
  Name,
  People,
  RequestError,
  heading,
  inputStyle,
  linkStyle,
  panel,
  quiet,
} from '../reports/Report.tsx';
import {
  debriefQuery,
  type DebriefReport,
  type Overrides,
} from '../reports/queries.ts';
import { Loading } from '../schedule/Events.tsx';

function Step({ step }: { step: DebriefReport['absences'][number]['step'] }) {
  if (!step) return null;
  return (
    <span
      className={
        'inline-flex flex-wrap items-center gap-x-2 rounded-md px-2 py-1 text-sm font-semibold ' +
        (step.isHighest
          ? 'bg-warning/10 text-warning ring-1 ring-warning'
          : 'bg-accent/10 text-accent')
      }
    >
      <FormattedMessage
        {...(step.isHighest ? m.highestStep : m.step)}
        values={{ position: step.position }}
      />
      <bdi data-i18n-exempt>{step.name}</bdi>
    </span>
  );
}

function Attendance({ report }: { report: DebriefReport }) {
  const intl = useIntl();
  const {
    event,
    tonight,
    sections,
    absences,
    flagged,
    guidance,
    unexpectedMarks,
  } = report;
  const columns = tonight.columns.map((c) => ({
    key: c.key,
    label: c.label,
    data: true,
  }));
  const counts = (values: Record<string, number>) =>
    columns.map((c) => values[c.key] ?? 0);
  return (
    <>
      <EventHeading event={event}>
        <p className={quiet}>
          <FormattedMessage
            {...m.weight}
            values={{ weight: formatNumber(event.weight as `${number}`, intl) }}
          />
        </p>
      </EventHeading>
      <section className="grid min-w-0 gap-3">
        <h2 className={heading}>
          <FormattedMessage {...m.bySection} />
        </h2>
        {tonight.rows.length ? (
          <Breakdown
            title={intl.formatMessage(m.bySection)}
            sections={sections}
            columns={columns}
            rows={tonight.rows.map((r) => ({
              sectionId: r.sectionId,
              values: counts(r.counts),
            }))}
            totals={counts(tonight.totals)}
          />
        ) : (
          <p className={quiet}>
            <FormattedMessage {...m.noPeople} />
          </p>
        )}
        {report.absenceNotice && (
          <p className={quiet} data-i18n-exempt>
            {report.absenceNotice}
          </p>
        )}
      </section>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className={guidance.length ? '' : 'col-span-full'}>
          <h2 className={heading}>
            <FormattedMessage {...m.absences} />
          </h2>
          {absences.length ? (
            <ul className="mt-2 divide-y divide-line/20">
              {absences.map((person) => (
                <li
                  key={person.orgPersonId}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <Name person={person} sections={sections} />
                  <div className="grid justify-items-start gap-1 text-sm sm:justify-items-end">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong
                        className={person.kind === 'awol' ? 'text-danger' : ''}
                      >
                        <FormattedMessage {...m[person.kind]} />
                      </strong>
                      {person.unmarked && (
                        <span className="rounded bg-warning/10 px-2 text-warning">
                          <FormattedMessage {...m.missing} />
                        </span>
                      )}
                      {/^\d+$/.test(person.pointsAfter) &&
                      person.pointsAfter !== '0' ? (
                        <FormattedMessage
                          {...m.ordinal}
                          values={{ number: person.pointsAfter }}
                        />
                      ) : (
                        <FormattedMessage
                          {...m.points}
                          values={{
                            points: formatNumber(
                              person.pointsAfter as `${number}`,
                              intl,
                            ),
                          }}
                        />
                      )}
                    </div>
                    <Step step={person.step} />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className={quiet}>
              <FormattedMessage {...m.noneAbsent} />
            </p>
          )}
          {report.hasUnmarked && (
            <p className={quiet}>
              <FormattedMessage {...m.missingHint} />
            </p>
          )}
        </section>
        {guidance.length > 0 && (
          <section className="grid gap-4 rounded-lg bg-surface p-5">
            <h2 className={heading}>
              <FormattedMessage {...m.guidance} />
            </h2>
            {guidance.map((step) => (
              <div key={step.position}>
                <Step step={step} />
                <p
                  data-i18n-exempt
                  className="mt-2 text-sm whitespace-pre-wrap"
                >
                  {step.guidance}
                </p>
              </div>
            ))}
          </section>
        )}
      </div>
      {flagged.some((group) => group.people.length) && (
        <section>
          <h2 className={heading}>
            <FormattedMessage {...m.flags} />
          </h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            {flagged
              .filter((group) => group.people.length)
              .map((group) => (
                <div key={group.attendanceValueDefId} className={panel}>
                  <h3 className="mb-2 font-medium" data-i18n-exempt>
                    {group.name}
                  </h3>
                  <People people={group.people} sections={sections} />
                </div>
              ))}
          </div>
        </section>
      )}
      {unexpectedMarks.length > 0 && (
        <section className={panel}>
          <h2 className={heading}>
            <FormattedMessage {...m.unexpected} />
          </h2>
          <ul className="mt-2 divide-y divide-line/20">
            {unexpectedMarks.map((person) => (
              <li
                key={person.orgPersonId}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <Name person={person} sections={sections} />
                <bdi data-i18n-exempt>{person.valueName}</bdi>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

type Production = DebriefReport['production'];

function RiskControls({
  production,
  apply,
  active,
  busy,
}: {
  production: Production;
  apply: (next: Overrides) => void;
  active: boolean;
  busy: boolean;
}) {
  const [draft, setDraft] = useState<{
    threshold: string;
    projected: boolean;
    invalid: boolean;
  }>();
  const { threshold, projected, invalid } = draft ?? {
    threshold: production.atRiskThreshold ?? '',
    projected: production.atRiskCountsProjected,
    invalid: false,
  };
  function submit(next: Overrides) {
    // Follow the displayed report again even when the effective policy is unchanged.
    setDraft(undefined);
    apply(next);
  }
  return (
    <form
      className="flex flex-wrap items-end gap-3 rounded-lg bg-surface p-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const value = threshold.trim();
        if (value && !Threshold.safeParse(value).success) {
          setDraft({ threshold, projected, invalid: true });
          return;
        }
        submit({
          ...(value && { atRiskThreshold: value }),
          countProjected: projected ? 'true' : 'false',
        });
      }}
    >
      <label className="w-44 font-medium">
        <FormattedMessage {...m.threshold} />
        <input
          className={inputStyle}
          value={threshold}
          disabled={busy}
          name="threshold"
          inputMode="decimal"
          aria-invalid={invalid}
          aria-describedby={invalid ? 'threshold-error' : undefined}
          onChange={(e) => {
            setDraft({ threshold: e.target.value, projected, invalid: false });
          }}
        />
      </label>
      <label className="flex min-h-(--tactus-min-target) items-center gap-2">
        <input
          type="checkbox"
          name="projected"
          className="size-5 accent-accent"
          checked={projected}
          disabled={busy}
          onChange={(e) => {
            setDraft({ threshold, projected: e.target.checked, invalid });
          }}
        />
        <FormattedMessage {...m.projected} />
      </label>
      <Button size="sm" type="submit" disabled={busy}>
        <FormattedMessage {...m.apply} />
      </Button>
      {active && (
        <Button
          size="sm"
          variant="link"
          disabled={busy}
          onClick={() => {
            submit({});
          }}
        >
          <FormattedMessage {...m.reset} />
        </Button>
      )}
      {invalid && (
        <p role="alert" id="threshold-error" className="w-full text-danger">
          <FormattedMessage {...m.thresholdHint} />
        </p>
      )}
    </form>
  );
}

function Outlook({
  report,
  children,
}: {
  report: DebriefReport;
  children: React.ReactNode;
}) {
  const intl = useIntl();
  const { slug: orgSlug } = useOrg();
  const admin = useCan('admin:write');
  const { production, sections, scope, event } = report;
  const date = (instant: string) =>
    formatInstant(Temporal.Instant.from(instant), {
      locale: intl.locale,
      timeZone: event.timeZone,
      style: 'date',
    });
  const points = (value: string) => formatNumber(value as `${number}`, intl);
  return (
    <section className="grid min-w-0 gap-4 border-t border-line/25 pt-6">
      <div>
        <h2 className={heading}>
          <FormattedMessage {...m.production} />
        </h2>
        <p className="font-medium" data-i18n-exempt>
          {event.productionName}
        </p>
        <p className={quiet} data-i18n-exempt>
          <FormattedMessage
            {...m.productionDates}
            values={{
              from: date(production.spanStart),
              to: date(production.spanEnd),
            }}
          />
        </p>
        <p className={quiet}>
          <FormattedMessage
            {...m.scope}
            values={{ scope: scope.kind, days: scope.windowDays ?? 0 }}
          />
        </p>
      </div>
      {children}
      <Breakdown
        title={intl.formatMessage(m.production)}
        sections={sections}
        columns={[
          { key: 'roster', label: intl.formatMessage(m.onRoster) },
          { key: 'risk', label: intl.formatMessage(m.risk) },
        ]}
        rows={production.rows.map((r) => ({
          sectionId: r.sectionId,
          values: [r.onRoster, r.atRisk],
        }))}
        totals={[production.onRosterTotal, production.atRisk.length]}
      />
      <div aria-live="polite">
        <h3 className={heading}>
          <FormattedMessage {...m.risk} />
        </h3>
        {production.atRisk.length > 0 ? (
          <ul className="divide-y divide-line/20">
            {production.atRisk.map((person) => (
              <li
                key={person.orgPersonId}
                className="flex flex-wrap items-center justify-between gap-2 py-3"
              >
                <Name person={person} sections={sections} />
                <p className={quiet}>
                  <FormattedMessage
                    {...m.scores}
                    values={{
                      soFar: points(person.pointsSoFar),
                      total: points(person.pointsTotal),
                      flagged: person.flaggedCount,
                    }}
                  />
                </p>
                <Step step={person.step} />
              </li>
            ))}
          </ul>
        ) : (
          <p className={quiet}>
            <FormattedMessage
              {...(production.atRiskThreshold === null
                ? m.riskUnset
                : m.riskNone)}
            />
          </p>
        )}
        {admin && production.atRiskThreshold === null && (
          <Link
            className={linkStyle}
            to="/o/$orgSlug/settings/attendance-policy"
            params={{ orgSlug }}
          >
            <FormattedMessage {...policy.title} />
          </Link>
        )}
      </div>
      {production.candidates.length > 0 && (
        <>
          <h3 className={heading}>
            <FormattedMessage {...m.candidates} />
          </h3>
          <People people={production.candidates} sections={sections} />
        </>
      )}
    </section>
  );
}

function SelectedDebrief({ eventId }: { eventId: string }) {
  const [overrides, apply] = useState<Overrides>({});
  const { data, error, isPlaceholderData } = useQuery({
    ...debriefQuery(useApi(), useOrg().id, eventId, overrides),
    // Only local overrides change during this component’s lifetime.
    placeholderData: (previous) => previous,
  });
  if (error) return <RequestError error={error} />;
  if (!data) return <Loading />;
  const production = data.production;
  return (
    <>
      <Attendance report={data} />
      <Outlook report={data}>
        <RiskControls
          production={production}
          apply={apply}
          active={overrides.countProjected !== undefined}
          busy={isPlaceholderData}
        />
      </Outlook>
    </>
  );
}

export function Debrief() {
  const { event } = useSearch({
    from: '/signedIn/o/$orgSlug/pages/reports/debrief',
  });
  return (
    <AttendanceReport period="past" event={event}>
      {(eventId) => <SelectedDebrief eventId={eventId} />}
    </AttendanceReport>
  );
}
