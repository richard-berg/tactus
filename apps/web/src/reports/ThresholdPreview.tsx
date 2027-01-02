import { Temporal } from '@tactus/clock';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { RulePreview } from './RulePreview.tsx';
import { Button } from '../components/ui/button.tsx';
import { formatInstant, formatNumber } from '../format/index.ts';
import { useCan, useOrg } from '../org/index.ts';
import { Loading } from '../schedule/Events.tsx';
import { EventPicker, RequestError, heading, panel, quiet } from './Report.tsx';
import { policy as m, reports } from './messages.ts';
import {
  choicesQuery,
  thresholdPreviewQuery,
  ReportError,
  type PolicyInput,
  type EventChoice,
} from './queries.ts';

type Scope = Pick<PolicyInput, 'scope' | 'windowDays'> & { ensembleId: string };

function PreviewAction({
  event,
  scope,
  thresholds,
}: {
  event: EventChoice;
  scope: Scope;
  thresholds: string[];
}) {
  const intl = useIntl();
  const [requested, request] = useState(false);
  const result = useQuery({
    ...thresholdPreviewQuery(
      useApi(),
      useOrg().id,
      event.id,
      scope,
      thresholds,
    ),
    enabled: requested,
  });
  const { error, isFetching } = result;
  const data = requested && !error && !isFetching ? result.data : undefined;
  const showNames = useCan('admin:read');
  const canReadPeople = useCan('people:read');
  const names = new Map(
    showNames && canReadPeople
      ? data?.people.map((person) => [person.id, person.displayName])
      : [],
  );
  function list(ids: string[], label: typeof m.entered) {
    return (
      <div>
        <dt className="font-medium">
          <FormattedMessage {...label} values={{ count: ids.length }} />
        </dt>
        <dd>
          {ids.length > 0 && names.size > 0 && (
            <ul className="mt-1 grid gap-1 text-muted">
              {ids.map(
                (id) =>
                  names.has(id) && (
                    <li key={id}>
                      <bdi data-i18n-exempt>{names.get(id)}</bdi>
                    </li>
                  ),
              )}
            </ul>
          )}
        </dd>
      </div>
    );
  }
  const points = (value: string | null) =>
    value === null
      ? intl.formatMessage(m.noStep)
      : formatNumber(value as `${number}`, intl);
  const code = error instanceof ReportError ? error.problem?.code : undefined;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={isFetching}
        className="w-full sm:w-fit"
        onClick={() => {
          if (requested) void result.refetch();
          else request(true);
        }}
      >
        <FormattedMessage {...m.preview} />
      </Button>
      <div role="status" className={quiet}>
        {isFetching && <FormattedMessage {...m.comparing} />}
        {data && (
          <FormattedMessage
            {...m.compared}
            values={{
              date: formatInstant(Temporal.Instant.from(data.asOf), {
                locale: intl.locale,
                timeZone: event.timeZone,
                style: 'dateTime',
              }),
              zone: event.timeZone,
            }}
          />
        )}
      </div>
      {requested &&
        error &&
        (code === 'thresholds_not_increasing' ||
        code === 'policy_scope_changed' ? (
          <p role="alert" className="text-danger">
            <FormattedMessage
              {...(code === 'thresholds_not_increasing'
                ? m.order
                : m.scopeChanged)}
            />
          </p>
        ) : (
          <RequestError error={error} />
        ))}
      {data && (
        <ol className="grid gap-3">
          {data.steps.map((step) => (
            <li
              key={step.position}
              className="rounded-lg border border-line/25 bg-bg p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold text-accent">
                  <FormattedMessage
                    {...reports.step}
                    values={{ position: step.position }}
                  />
                </h3>
                <p className={quiet}>
                  <FormattedMessage
                    {...m.thresholdChange}
                    values={{
                      current: points(step.current),
                      proposed: points(step.proposed),
                    }}
                  />
                </p>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-3 wrap-anywhere">
                {list(step.entered, m.entered)}
                {list(step.exited, m.exited)}
              </dl>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function EventPreview({
  scope,
  thresholds,
  baseline,
  invalid,
}: {
  scope: Scope;
  thresholds: string[];
  baseline: string[];
  invalid: boolean;
}) {
  const [selected, select] = useState<string>();
  const { data, error } = useQuery(choicesQuery(useApi(), useOrg().id, 'past'));
  if (error) return <RequestError error={error} />;
  if (!data) return <Loading />;
  const items = data.filter((event) => event.ensembleId === scope.ensembleId);
  const event = items.find((item) => item.id === selected) ?? items[0];
  if (!event)
    return (
      <p className={quiet}>
        <FormattedMessage {...m.noEvents} />
      </p>
    );
  return (
    <>
      <EventPicker
        items={items}
        period="past"
        eventId={event.id}
        onSelect={select}
      />
      <p className={quiet + ' wrap-anywhere'}>
        <bdi data-i18n-exempt className="block">
          {event.productionName}
        </bdi>
        <bdi data-i18n-exempt>{event.title}</bdi>
      </p>
      {invalid ? (
        <p>
          <FormattedMessage {...reports.thresholdHint} />
        </p>
      ) : (
        <PreviewAction
          key={JSON.stringify([event.id, scope, thresholds, baseline])}
          event={event}
          scope={scope}
          thresholds={thresholds}
        />
      )}
      <RulePreview
        key={JSON.stringify([event.id, scope, baseline])}
        eventId={event.id}
        scope={scope}
      />
    </>
  );
}

export function ThresholdPreview({
  ensembleId,
  saved,
  draft,
  invalid,
}: {
  ensembleId: string;
  saved: PolicyInput | null;
  draft: PolicyInput;
  invalid: boolean;
}) {
  const scope = {
    ensembleId,
    scope: saved?.scope ?? 'production',
    windowDays: saved?.windowDays ?? null,
  };
  if (!useCan('attendance:read')) return null;
  return (
    <section
      className={panel + ' grid gap-3 bg-surface'}
      aria-labelledby="preview-heading"
    >
      <h2 id="preview-heading" className={heading}>
        <FormattedMessage {...m.previewHeading} />
      </h2>
      <p className={quiet}>
        <FormattedMessage {...m.previewHint} />
      </p>
      {draft.scope !== scope.scope || draft.windowDays !== scope.windowDays ? (
        <p>
          <FormattedMessage {...m.scopeChanged} />
        </p>
      ) : (
        <EventPreview
          invalid={invalid}
          scope={scope}
          thresholds={draft.steps.map((step) => step.threshold)}
          baseline={saved?.steps.map((step) => step.threshold) ?? []}
        />
      )}
    </section>
  );
}
