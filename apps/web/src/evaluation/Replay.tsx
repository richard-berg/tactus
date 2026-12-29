import type { components } from '@tactus/api-client';
import { Temporal } from '@tactus/clock';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi, useClock } from '../app/context.ts';
import { Button } from '../components/ui/button.tsx';
import { formatInstant } from '../format/index.ts';
import { orgQueryKey, useOrg } from '../org/index.ts';
import { formatDateRange } from '../schedule/Events.tsx';
import { AsOfPicker, useTimeTravel } from '../time-travel/index.ts';
import { replay } from './messages.ts';
import {
  EvaluationError,
  subjectsQuery,
  targetsQuery,
  type Result,
  type Subject,
  type SubjectOption,
  type Target,
} from './queries.ts';
import { Dialog, Failure, fieldClass } from './shared.tsx';

export function Replay() {
  const [open, setOpen] = useState(false);
  function close() {
    setOpen(false);
  }
  return (
    <>
      <Button
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
      >
        <FormattedMessage {...replay.open} />
      </Button>
      {open && (
        <Dialog title={replay.open} onClose={close}>
          <ReplayForm close={close} />
          <form method="dialog" className="flex justify-end">
            <Button type="submit" variant="outline">
              <FormattedMessage {...replay.close} />
            </Button>
          </form>
        </Dialog>
      )}
    </>
  );
}

function ReplayForm({ close }: { close: () => void }) {
  const api = useApi();
  const clock = useClock();
  const { asOf, exit } = useTimeTravel();
  const historyId = useId();
  const { id: orgId, timeZone } = useOrg();
  const client = useQueryClient();
  const intl = useIntl();
  const [kind, setKind] = useState<Target['kind']>('report_schedule');
  const historicalReports = asOf !== null && kind === 'report_schedule';
  const [id, setId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  // Keep the original offset through a repeated hour, even when opened live.
  const [initial] = useState(
    () =>
      asOf ??
      clock.now().round({ smallestUnit: 'minute', roundingMode: 'floor' }),
  );
  const [instant, setInstant] = useState<Temporal.Instant | null>(initial);
  const run = useMutation({
    gcTime: 0,
    networkMode: 'always',
    mutationFn: async (body: components['schemas']['ReplayRequest']) => {
      const { data, error } = await api.POST('/api/v1/orgs/{orgId}/replays', {
        params: { path: { orgId } },
        body,
      });
      if (!data) throw new EvaluationError(error);
      return data;
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: orgQueryKey(orgId, 'evaluation') }),
  });
  const targets = useQuery(targetsQuery(api, orgId, kind));
  const selected = targets.data?.find((item) => item.id === id);
  const type = selected?.subject ?? null;
  const subjects = useQuery(subjectsQuery(api, orgId, type, instant));
  const subject =
    type && subjects.data?.some((item) => item.id === subjectId)
      ? { type, id: subjectId }
      : null;
  const loadEvents = type === 'event' && instant === null;
  const ready =
    selected &&
    (!type || subject || loadEvents) &&
    !targets.error &&
    !subjects.error &&
    !run.isPending;

  function changeInstant(at: Temporal.Instant | null) {
    run.reset();
    if (type === 'event') setSubjectId('');
    setInstant(at);
  }

  if (run.data) return <ReplayResult result={run.data} close={close} />;
  return (
    <>
      {!historicalReports && (
        <p className="text-sm text-muted">
          <FormattedMessage {...replay.hint} />
        </p>
      )}
      <fieldset
        className="min-w-0 space-y-3 text-sm sm:space-y-4 sm:text-base"
        disabled={run.isPending}
      >
        <label className="block font-medium">
          <FormattedMessage {...replay.kind} />
          <select
            className={fieldClass}
            value={kind}
            onChange={(event) => {
              run.reset();
              setKind(
                event.target.value === 'report_schedule'
                  ? 'report_schedule'
                  : 'reminder_rule',
              );
              setId('');
              setSubjectId('');
            }}
          >
            <option value="report_schedule">
              {intl.formatMessage(replay.report)}
            </option>
            <option value="reminder_rule">
              {intl.formatMessage(replay.reminder)}
            </option>
          </select>
        </label>
        {historicalReports && (
          <div className="space-y-2 rounded-md bg-surface p-3 text-sm">
            <p id={historyId}>
              <FormattedMessage {...replay.history} />
            </p>
            <Button variant="outline" size="sm" onClick={exit}>
              <FormattedMessage {...replay.exit} />
            </Button>
          </div>
        )}
        <label className="block font-medium">
          <FormattedMessage {...replay.target} />
          <select
            className={fieldClass}
            aria-describedby={historicalReports ? historyId : undefined}
            required
            value={selected?.id ?? ''}
            disabled={!targets.data?.length}
            onChange={(event) => {
              run.reset();
              setId(event.target.value);
              setSubjectId('');
            }}
          >
            <option value="">
              {intl.formatMessage(
                targets.data?.length === 0 ? replay.empty : replay.choose,
              )}
            </option>
            {targets.data?.map((item) => (
              <option key={item.id} value={item.id} data-i18n-exempt>
                {item.active
                  ? item.name
                  : intl.formatMessage(replay.inactive, { name: item.name })}
              </option>
            ))}
          </select>
        </label>
        {type && (
          <label className="block font-medium">
            <FormattedMessage {...replay[type]} />
            <select
              className={fieldClass}
              required
              value={subject?.id ?? ''}
              disabled={!subjects.data?.length}
              onChange={(event) => {
                run.reset();
                setSubjectId(event.target.value);
              }}
            >
              <option value="">
                {intl.formatMessage(
                  subjects.data?.length === 0
                    ? replay.noSubjects
                    : replay.chooseSubject,
                )}
              </option>
              {subjects.data && (
                <SubjectOptions type={type} items={subjects.data} />
              )}
            </select>
          </label>
        )}
        <AsOfPicker
          value={initial}
          timeZone={timeZone}
          max={clock}
          onChange={changeInstant}
          submitDisabled={!ready}
          submitLabel={loadEvents ? replay.loadEvents : replay.submit}
          onSubmit={(at) => {
            if (!ready) return;
            // A formerly future minute can become valid without another edit.
            // Load its event window before allowing a replay.
            if (type === 'event' && !instant?.equals(at)) {
              changeInstant(at);
              return;
            }
            const target: Target =
              kind === 'report_schedule'
                ? { kind, id }
                : { kind, id, ...(subject && { subject }) };
            run.mutate({ target, asOf: at.toString() });
          }}
        />
      </fieldset>
      {(targets.error || subjects.error || run.error) && (
        <Failure error={targets.error ?? subjects.error ?? run.error} />
      )}
    </>
  );
}

export function SubjectOptions({
  type,
  items,
}: {
  type: Subject['type'];
  items: SubjectOption[];
}) {
  const intl = useIntl();
  const { timeZone } = useOrg();
  const production = type === 'production';
  const choices = items.map((item) => {
    const { id, name: title } = item;
    if ('startDate' in item)
      return {
        id,
        label: intl.formatMessage(replay.allDayLabel, {
          title,
          dates: formatDateRange(
            intl,
            Temporal.PlainDate.from(item.startDate),
            Temporal.PlainDate.from(item.endDate),
          ),
        }),
      };
    if (!item.startsAt) return { id, label: title };
    return {
      id,
      label: intl.formatMessage(
        production ? replay.productionLabel : replay.eventLabel,
        {
          title,
          instant: formatInstant(Temporal.Instant.from(item.startsAt), {
            locale: intl.locale,
            timeZone,
            style: production ? 'date' : 'dateTime',
          }),
        },
      ),
    };
  });
  // Even undated productions or starts with the same local label must be distinguishable.
  const labels = Map.groupBy(choices, ({ label }) => label);
  const suffixes = Map.groupBy(choices, ({ id }) => id.slice(-8));
  return choices.map(({ id, label }) => {
    const suffix = id.slice(-8);
    return (
      <option key={id} value={id} data-i18n-exempt>
        {labels.get(label)?.length === 1
          ? label
          : intl.formatMessage(replay.subjectId, {
              id: suffixes.get(suffix)?.length === 1 ? suffix : id,
              label,
            })}
      </option>
    );
  });
}

export function ReplayResult({
  result,
  close,
}: {
  result: Result;
  close: () => void;
}) {
  const { slug: orgSlug } = useOrg();
  const { target, outcome, capturedMailIds, noAddress, suppressed } = result;
  return (
    <div role="status" className="space-y-3">
      <p className="text-lg font-semibold">
        {outcome === 'captured' ? (
          <FormattedMessage
            {...replay.captured}
            values={{ count: capturedMailIds.length }}
          />
        ) : (
          <FormattedMessage {...replay.none} />
        )}
      </p>
      {noAddress > 0 && (
        <p>
          <FormattedMessage
            {...replay.noAddress}
            values={{ count: noAddress }}
          />
        </p>
      )}
      {suppressed.leave > 0 && (
        <p>
          <FormattedMessage
            {...replay.leave}
            values={{ count: suppressed.leave }}
          />
        </p>
      )}
      {suppressed.cap > 0 && (
        <p>
          <FormattedMessage
            {...replay.cap}
            values={{ count: suppressed.cap }}
          />
        </p>
      )}
      {outcome === 'captured' && (
        <Button asChild>
          <Link
            to="/o/$orgSlug/admin/evaluation/outbox"
            params={{ orgSlug }}
            search={{ originId: target.id, reason: 'replay' }}
            onClick={close}
          >
            <FormattedMessage {...replay.show} />
          </Link>
        </Button>
      )}
    </div>
  );
}
