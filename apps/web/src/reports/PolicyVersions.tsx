import { Temporal } from '@tactus/clock';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { useCan, useOrg } from '../org/index.ts';
import { orgAccessOptions } from '../org/queries.ts';
import { DateRange, Loading } from '../schedule/Events.tsx';
import { productionsQuery } from '../schedule/queries.ts';
import { ZonedInstant } from '../time-travel/AsOfPicker.tsx';
import { CommandButton } from '../time-travel/CommandButton.tsx';
import { RequestError, heading, inputStyle, panel, quiet } from './Report.tsx';
import { EventPreview } from './ThresholdPreview.tsx';
import { versionsQuery, type PolicyInput } from './queries.ts';
import { versions as m } from './version-messages.ts';
import {
  adoptionLabels,
  effectiveInstant,
  eligibleProductions,
  type Timing,
} from './version-options.ts';

export function usePolicyTiming(ensembleId: string, allowAdoption: boolean) {
  const org = useOrg();
  const [options, set] = useState<Timing>();
  const canRead = useCan('schedule:read');
  const showProductions = allowAdoption && canRead && options !== undefined;
  const query = useQuery({
    ...productionsQuery(useApi(), org.id),
    ...orgAccessOptions,
    enabled: showProductions,
  });
  const choices =
    showProductions && !query.error && query.data
      ? eligibleProductions(query.data.items, ensembleId)
      : [];
  const selected = options?.selected ?? [];
  const stale = selected.some((id) => !choices.some((item) => item.id === id));
  const effectiveAt = options?.local
    ? effectiveInstant(options.local, org.timeZone)
    : undefined;
  const invalid = options?.local != null && effectiveAt === undefined;
  return {
    options,
    set,
    choices,
    showProductions,
    stale,
    invalid,
    error: query.error,
    loading: query.isFetching,
    blocked: invalid || stale || (selected.length > 0 && query.isFetching),
    fields: {
      ...(effectiveAt && { effectiveAt }),
      ...(selected.length && { adoptProductionIds: selected }),
    },
  };
}

export function PolicyTiming({
  timing,
  disabled,
  initial,
  production,
  change,
}: {
  timing: ReturnType<typeof usePolicyTiming>;
  disabled: boolean;
  initial: boolean;
  production: boolean;
  change: (next?: Timing) => void;
}) {
  const { timeZone } = useOrg();
  const { options, choices, showProductions, stale, invalid, error, loading } =
    timing;
  return (
    <section className={panel + ' grid gap-3'} aria-labelledby="policy-timing">
      <h2 className={heading} id="policy-timing">
        <FormattedMessage {...m.timing} />
      </h2>
      <p className={quiet}>
        <FormattedMessage
          {...(initial ? m.first : production ? m.production : m.ensemble)}
        />
      </p>
      <CommandButton
        type="button"
        variant="outline"
        className="sm:justify-self-start"
        disabled={disabled}
        aria-expanded={Boolean(options)}
        onClick={() => {
          change(options ? undefined : { local: null, selected: [] });
        }}
      >
        <FormattedMessage {...(options ? m.reset : m.expand)} />
      </CommandButton>
      {options && (
        <>
          <label className="flex min-h-(--tactus-min-target) items-center gap-2 font-medium">
            <input
              className="size-5 shrink-0 accent-accent"
              type="checkbox"
              disabled={disabled}
              checked={options.local !== null}
              onChange={(e) => {
                change({ ...options, local: e.target.checked ? '' : null });
              }}
            />
            <FormattedMessage {...m.date} />
          </label>
          {options.local !== null && (
            <div className="min-w-0">
              <label
                htmlFor="policy-effective"
                className="font-medium wrap-anywhere"
              >
                <FormattedMessage {...m.local} values={{ zone: timeZone }} />
              </label>
              <input
                id="policy-effective"
                className={inputStyle}
                type="datetime-local"
                required
                disabled={disabled}
                value={options.local}
                aria-invalid={invalid && options.local !== ''}
                aria-describedby={
                  invalid && options.local !== ''
                    ? 'policy-date-error'
                    : undefined
                }
                onChange={(e) => {
                  change({ ...options, local: e.target.value });
                }}
              />
              {invalid && options.local !== '' && (
                <p id="policy-date-error" role="alert" className="text-danger">
                  <FormattedMessage {...m.invalid} />
                </p>
              )}
            </div>
          )}
          {showProductions && (
            <fieldset disabled={disabled || loading} className="min-w-0">
              <legend className="font-medium">
                <FormattedMessage {...m.adopt} />
              </legend>
              <p className={quiet}>
                <FormattedMessage {...m.adoptHint} />
              </p>
              {error ? (
                <RequestError error={error} />
              ) : loading ? (
                <Loading />
              ) : choices.length ? (
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  {adoptionLabels(choices, timeZone).map(
                    ({ id, name, dates, showId }) => (
                      <label
                        key={id}
                        className="flex min-h-(--tactus-min-target) items-center gap-2"
                      >
                        <input
                          type="checkbox"
                          className="size-5 shrink-0 accent-accent"
                          checked={options.selected.includes(id)}
                          onChange={(e) => {
                            change({
                              ...options,
                              selected: e.target.checked
                                ? [...options.selected, id]
                                : options.selected.filter(
                                    (value) => value !== id,
                                  ),
                            });
                          }}
                        />
                        <span className="grid min-w-0 wrap-anywhere">
                          <bdi data-i18n-exempt>{name}</bdi>
                          <span className={quiet}>
                            {dates ? (
                              <DateRange {...dates} />
                            ) : (
                              <FormattedMessage {...m.undated} />
                            )}
                          </span>
                          {showId && (
                            <span className={quiet}>
                              <FormattedMessage
                                {...m.productionId}
                                values={{
                                  id: <bdi data-i18n-exempt>{id}</bdi>,
                                }}
                              />
                            </span>
                          )}
                        </span>
                      </label>
                    ),
                  )}
                </div>
              ) : (
                <p className="mt-2">
                  <FormattedMessage {...m.none} />
                </p>
              )}
            </fieldset>
          )}
          {stale && (
            <p role="alert" className="text-danger">
              <FormattedMessage {...m.stale} />
            </p>
          )}
          <p className={quiet}>
            <FormattedMessage {...m.preview} />
          </p>
        </>
      )}
    </section>
  );
}

export function VersionHistory({
  ensembleId,
  saved,
}: {
  ensembleId: string;
  saved: PolicyInput | null;
}) {
  const intl = useIntl();
  const canCompare = useCan('attendance:read');
  const [alternative, select] = useState('');
  const [open, setOpen] = useState(false);
  const { id, timeZone } = useOrg();
  const { data, error, isFetching } = useQuery({
    ...versionsQuery(useApi(), id, ensembleId),
    enabled: open,
  });
  const selected = data?.find((row) => row.id === alternative);
  function at(value: string) {
    return (
      <ZonedInstant
        instant={Temporal.Instant.from(value)}
        timeZone={timeZone}
      />
    );
  }
  return (
    <details
      className={panel}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) select('');
      }}
    >
      <summary className="min-h-(--tactus-min-target) cursor-pointer py-3 font-medium text-accent">
        <FormattedMessage {...m.history} />
      </summary>
      {open &&
        (error ? (
          <RequestError error={error} />
        ) : !data || isFetching ? (
          <Loading />
        ) : data.length ? (
          <>
            <p className={quiet}>
              <FormattedMessage {...m.historyHint} />
            </p>
            <ol className="mt-3 grid gap-2">
              {data.map((row) => (
                <li
                  key={row.id}
                  className="grid gap-1 rounded-lg bg-surface p-3 wrap-anywhere"
                >
                  <div className="flex flex-wrap gap-x-3 font-medium">
                    <span className="text-accent">
                      <FormattedMessage
                        {...m.revision}
                        values={{ number: row.revision }}
                      />
                    </span>
                    <bdi data-i18n-exempt>{row.policy.name}</bdi>
                  </div>
                  <span>
                    <FormattedMessage
                      {...m.effective}
                      values={{ date: at(row.effectiveAt) }}
                    />
                  </span>
                  <span className={quiet}>
                    <FormattedMessage
                      {...m.recorded}
                      values={{ date: at(row.recordedAt) }}
                    />
                  </span>
                  {row.baseline && (
                    <span className={quiet}>
                      <FormattedMessage {...m.baseline} />
                    </span>
                  )}
                </li>
              ))}
            </ol>
            {canCompare && (
              <section
                className="mt-4 grid min-w-0 gap-3"
                aria-labelledby="compare-version"
              >
                <h2 className={heading} id="compare-version">
                  <FormattedMessage {...m.comparison} />
                </h2>
                <p className={quiet}>
                  <FormattedMessage {...m.compareHint} />
                </p>
                <label className="min-w-0 font-medium">
                  <FormattedMessage {...m.alternative} />
                  <select
                    className={inputStyle}
                    value={selected?.id ?? ''}
                    onChange={(e) => {
                      select(e.target.value);
                    }}
                  >
                    <option value="">{intl.formatMessage(m.choose)}</option>
                    {data.map((row) => (
                      <option key={row.id} value={row.id} data-i18n-exempt>
                        {intl.formatMessage(m.option, {
                          number: row.revision,
                          name: row.policy.name,
                        })}
                      </option>
                    ))}
                  </select>
                </label>
                {selected && (
                  <EventPreview
                    draft={{ versionId: selected.id }}
                    scope={{
                      ensembleId,
                      scope: saved?.scope ?? 'production',
                      windowDays: saved?.windowDays ?? null,
                    }}
                  />
                )}
              </section>
            )}
          </>
        ) : (
          <p>
            <FormattedMessage {...m.empty} />
          </p>
        ))}
    </details>
  );
}
