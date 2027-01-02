import {
  ATTENDANCE_POLICY_PRESETS,
  ESCALATION_SCOPES,
  MAX_ESCALATION_STEPS,
  Threshold,
} from '@tactus/domain/attendance-policy-settings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { useCan, useOrg } from '../org/index.ts';
import { policy as m, reports } from '../reports/messages.ts';
import {
  ensemblesQuery,
  policyMutation,
  policyQuery,
  ReportError,
  type PolicyInput,
} from '../reports/queries.ts';
import {
  RequestError,
  ScheduleLink,
  heading,
  inputStyle,
  linkStyle,
  panel,
  quiet,
} from '../reports/Report.tsx';
import {
  PolicyTiming,
  usePolicyTiming,
  VersionHistory,
} from '../reports/PolicyVersions.tsx';
import { versions } from '../reports/version-messages.ts';
import { ThresholdPreview } from '../reports/ThresholdPreview.tsx';
import { Loading } from '../schedule/Events.tsx';
import { PageHeading } from '../shell/PageHeading.tsx';
import { PageError } from '../shell/Shell.tsx';
import { CommandButton } from '../time-travel/CommandButton.tsx';
import { useReadOnly } from '../time-travel/hooks.ts';

const blank: PolicyInput = {
  name: '',
  scope: 'production',
  windowDays: null,
  atRiskThreshold: null,
  atRiskCountsProjected: true,
  steps: [],
};

// Strip the resource IDs before sending the strict public input shape.
function editable({
  name,
  scope,
  windowDays,
  atRiskThreshold,
  atRiskCountsProjected,
  steps,
}: PolicyInput): PolicyInput {
  return {
    name,
    scope,
    windowDays,
    atRiskThreshold,
    atRiskCountsProjected,
    steps,
  };
}

function stepRejection(error: unknown) {
  if (
    !(error instanceof ReportError) ||
    !error.problem?.type.endsWith('/command-rejected')
  )
    return;
  const index = error.problem.details?.['stepIndex'];
  if (
    error.problem.code === 'thresholds_not_increasing' &&
    typeof index === 'number' &&
    Number.isSafeInteger(index) &&
    index >= 0
  )
    return index;
}

function PointField({
  id,
  step,
  value,
  invalid,
  order,
  change,
}: {
  id: string;
  step?: boolean;
  value: string;
  invalid: boolean;
  order?: boolean;
  change: (value: string) => void;
}) {
  const error = invalid || order;
  return (
    <div>
      <label className="block font-medium" htmlFor={id}>
        <FormattedMessage {...(step ? m.points : reports.threshold)} />
      </label>
      <input
        id={id}
        className={inputStyle}
        inputMode="decimal"
        required={step}
        value={value}
        onChange={(e) => {
          change(e.target.value);
        }}
        aria-invalid={Boolean(error)}
        aria-describedby={error || !step ? id + '-help' : undefined}
      />
      {error ? (
        <p
          role="alert"
          className="mt-1 font-medium text-danger"
          id={id + '-help'}
        >
          <FormattedMessage {...(order ? m.order : reports.thresholdHint)} />
        </p>
      ) : (
        !step && (
          <p id={id + '-help'} className="mt-1 text-muted">
            <FormattedMessage {...m.optional} />
          </p>
        )
      )}
    </div>
  );
}

type Step = PolicyInput['steps'][number];

function Editor({ ensembleId }: { ensembleId: string }) {
  const api = useApi();
  const org = useOrg();
  const intl = useIntl();
  const client = useQueryClient();
  const readOnly = useReadOnly();
  const { data, error } = useQuery(policyQuery(api, org.id, ensembleId));
  const [draft, setDraft] = useState<PolicyInput>();
  const [preset, showPreset] = useState(false);
  const [checked, check] = useState(false);
  const write = useMutation(policyMutation(api, org.id, ensembleId, client));
  const value = draft ?? data ?? blank;
  const { steps } = value;
  const production = value.scope === 'production';
  const history = useCan('admin:read');
  const timing = usePolicyTiming(ensembleId, !!data && production && !readOnly);
  const code =
    write.error instanceof ReportError ? write.error.problem?.code : undefined;
  const rejected = stepRejection(write.error);
  useEffect(() => {
    if (rejected !== undefined)
      document.getElementById('threshold-' + String(rejected))?.focus();
  }, [rejected]);
  if (error) return <PageError error={error} />;
  if (data === undefined) return <Loading />;
  const disabled = write.isPending || readOnly;
  function patch(changes: Partial<PolicyInput>) {
    // A scope change clears production choices. Preserve an explicit date
    // so a scheduled edit cannot silently turn into an immediate one.
    if (changes.scope !== undefined)
      timing.set((current) =>
        current?.local == null ? undefined : { ...current, selected: [] },
      );
    setDraft({ ...value, ...changes });
    showPreset(false);
    write.reset();
  }
  function edit(index: number, next: Partial<Step>) {
    patch({
      steps: steps.map((step, i) =>
        index === i ? { ...step, ...next } : step,
      ),
    });
  }
  const badRisk =
    value.atRiskThreshold !== null &&
    !Threshold.safeParse(value.atRiskThreshold).success;
  const badSteps = steps.map(
    (step) => !Threshold.safeParse(step.threshold).success,
  );
  return (
    <form
      className="grid min-w-0 gap-6 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        check(true);
        showPreset(false);
        const issue = badRisk
          ? 'risk-threshold'
          : badSteps.includes(true)
            ? 'threshold-' + String(badSteps.indexOf(true))
            : null;
        if (issue) {
          document.getElementById(issue)?.focus();
          return;
        }
        if (write.isPending || timing.blocked) return;
        write.mutate(
          { ...editable(value), ...timing.fields },
          {
            onSuccess: () => {
              setDraft(undefined);
              timing.set(undefined);
              check(false);
            },
          },
        );
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        {readOnly && (
          <p className={quiet}>
            <FormattedMessage {...m.historical} />
          </p>
        )}
        {data === null && !draft && !readOnly && (
          <div className="max-w-md">
            <p>
              <FormattedMessage {...m.new} />
            </p>
            <a href="#policy-name" className={linkStyle}>
              <FormattedMessage {...m.create} />
            </a>
          </div>
        )}
        <CommandButton
          variant="outline"
          disabled={write.isPending}
          onClick={() => {
            patch(ATTENDANCE_POLICY_PRESETS.cantori);
            showPreset(true);
            check(false);
          }}
        >
          <FormattedMessage {...m.preset} />
        </CommandButton>
        {preset && (
          <p role="status" className={quiet}>
            <FormattedMessage {...m.presetReady} />
          </p>
        )}
      </div>
      <fieldset
        disabled={disabled}
        className="grid min-w-0 gap-4 rounded-lg bg-surface p-5 sm:grid-cols-2"
      >
        <legend className="sr-only">
          <FormattedMessage {...m.settings} />
        </legend>
        <h2 className={heading + ' sm:col-span-2'}>
          <FormattedMessage {...m.settings} />
        </h2>
        <label className="font-medium sm:col-span-2">
          <FormattedMessage {...m.name} />
          <input
            id="policy-name"
            value={value.name}
            onChange={(e) => {
              patch({ name: e.target.value });
            }}
            required
            maxLength={80}
            className={inputStyle}
          />
        </label>
        <label className="font-medium">
          <FormattedMessage {...m.scope} />
          <select
            className={inputStyle}
            value={value.scope}
            onChange={(e) => {
              const scope = ESCALATION_SCOPES.find((s) => s === e.target.value);
              if (scope) patch({ scope, windowDays: null });
            }}
          >
            {ESCALATION_SCOPES.map((scope) => (
              <option key={scope} value={scope}>
                {intl.formatMessage(
                  scope === 'rolling_window' ? m.rollingWindow : m[scope],
                )}
              </option>
            ))}
          </select>
        </label>
        {value.scope === 'rolling_window' && (
          <label className="font-medium">
            <FormattedMessage {...m.days} />
            <input
              type="number"
              min={1}
              max={366}
              required
              className={inputStyle}
              value={value.windowDays ?? ''}
              onChange={(e) => {
                patch({
                  windowDays: e.target.value ? e.target.valueAsNumber : null,
                });
              }}
            />
          </label>
        )}
        <div className="sm:col-start-1">
          <PointField
            id="risk-threshold"
            value={value.atRiskThreshold ?? ''}
            invalid={checked && badRisk}
            change={(next) => {
              patch({ atRiskThreshold: next || null });
            }}
          />
        </div>
        <label className="flex min-h-(--tactus-min-target) items-center gap-2 font-medium">
          <input
            type="checkbox"
            className="size-5 accent-accent"
            checked={value.atRiskCountsProjected}
            onChange={(e) => {
              patch({ atRiskCountsProjected: e.target.checked });
            }}
          />
          <FormattedMessage {...reports.projected} />
        </label>
      </fieldset>
      <div>
        <h2 className={heading}>
          <FormattedMessage {...m.ladder} />
        </h2>
        <p className={quiet}>
          <FormattedMessage
            {...m.instructions}
            values={{ max: MAX_ESCALATION_STEPS }}
          />
        </p>
      </div>
      {steps.map((step, index) => (
        <fieldset
          key={index}
          disabled={disabled}
          className={
            panel +
            ' grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] ' +
            (index === rejected ? 'border-danger' : '')
          }
        >
          <legend className="px-2 font-semibold text-accent">
            <FormattedMessage
              {...reports.step}
              values={{ position: index + 1 }}
            />
          </legend>
          <PointField
            id={'threshold-' + String(index)}
            step
            value={step.threshold}
            invalid={checked && Boolean(badSteps[index])}
            order={index === rejected}
            change={(threshold) => {
              edit(index, { threshold });
            }}
          />
          <label className="font-medium">
            <FormattedMessage {...m.stepName} />
            <input
              required
              maxLength={80}
              value={step.name}
              className={inputStyle}
              onChange={(e) => {
                edit(index, { name: e.target.value });
              }}
            />
          </label>
          <label className="font-medium sm:col-span-2">
            <FormattedMessage {...m.guidance} />
            <textarea
              data-i18n-exempt
              value={step.guidance}
              rows={2}
              maxLength={2000}
              className={inputStyle}
              onChange={(e) => {
                edit(index, { guidance: e.target.value });
              }}
            />
          </label>
          <CommandButton
            variant="link"
            size="sm"
            className="w-fit px-0 text-danger"
            aria-label={intl.formatMessage(m.removeLabel, {
              position: index + 1,
            })}
            onClick={() => {
              patch({ steps: steps.filter((_, i) => i !== index) });
            }}
          >
            <FormattedMessage {...m.remove} />
          </CommandButton>
        </fieldset>
      ))}
      {!readOnly && (
        <PolicyTiming
          timing={timing}
          initial={data === null}
          production={production}
          disabled={disabled}
          change={(next) => {
            timing.set(next);
            write.reset();
            showPreset(false);
          }}
        />
      )}
      {!disabled && (steps.length > 0 || Boolean(data?.steps.length)) && (
        <ThresholdPreview
          ensembleId={ensembleId}
          saved={data}
          draft={value}
          invalid={badSteps.includes(true)}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CommandButton
          variant="outline"
          disabled={write.isPending || steps.length >= MAX_ESCALATION_STEPS}
          onClick={() => {
            patch({
              steps: [...steps, { threshold: '', name: '', guidance: '' }],
            });
          }}
        >
          <FormattedMessage {...m.add} />
        </CommandButton>
        <CommandButton
          disabled={write.isPending || timing.blocked}
          type="submit"
        >
          <FormattedMessage {...m.save} />
        </CommandButton>
      </div>
      {write.error &&
        (rejected === undefined || rejected >= steps.length) &&
        (code === 'initial_policy_must_be_active' ||
        code === 'policy_history_unavailable' ||
        code === 'inactive_production' ? (
          <p role="alert" className="text-danger">
            <FormattedMessage
              {...(code === 'initial_policy_must_be_active'
                ? versions.initial
                : code === 'policy_history_unavailable'
                  ? versions.early
                  : versions.stale)}
            />
          </p>
        ) : (
          <RequestError error={write.error} />
        ))}
      <p role="status" className="font-medium text-success">
        {write.isSuccess && (
          <FormattedMessage
            {...('changed' in write.data
              ? write.data.changed
                ? versions.saved
                : versions.unchanged
              : m.saved)}
          />
        )}
      </p>
      {history && <VersionHistory ensembleId={ensembleId} saved={data} />}
    </form>
  );
}

export function AttendancePolicyPage() {
  const org = useOrg();
  const [selected, select] = useState<string>();
  const { data, error } = useQuery(ensemblesQuery(useApi(), org.id));
  if (error) return <PageError error={error} />;
  if (!data) return <Loading />;
  const current = data.find((item) => item.id === selected) ?? data[0];
  return (
    <div className="grid max-w-3xl gap-5">
      <PageHeading org={org.name} />
      {current ? (
        <>
          <label className="block min-w-0 text-sm font-medium">
            <FormattedMessage {...m.ensemble} />
            <select
              className={inputStyle}
              value={current.id}
              onChange={(e) => {
                select(e.target.value);
              }}
            >
              {data.map((item) => (
                <option value={item.id} key={item.id} data-i18n-exempt>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <Editor
            key={[org.id, current.id, org.timeZone].join(':')}
            ensembleId={current.id}
          />
        </>
      ) : (
        <div className={panel}>
          <p>
            <FormattedMessage {...m.noEnsembles} />
          </p>
          <ScheduleLink />
        </div>
      )}
    </div>
  );
}
