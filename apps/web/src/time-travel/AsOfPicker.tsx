import { type Clock, Temporal } from '@tactus/clock';
import { useId, useState } from 'react';
import { type MessageDescriptor, FormattedMessage, useIntl } from 'react-intl';
import { Button } from '../components/ui/button.tsx';
import { formatInstant } from '../format/index.ts';
import { resolveTimeZone } from '../i18n/locale.ts';
import { messages } from './messages.ts';
const zonedMessage: MessageDescriptor = messages.zoned;
const localMessage: MessageDescriptor = messages.local;
const zoneMessage: MessageDescriptor = messages.zone;

export function pickerInstant(
  date: string,
  time: string,
  timeZone: string,
  max: Temporal.Instant,
  value: Temporal.Instant | null = null,
) {
  try {
    const local = Temporal.PlainDate.from(date).toPlainDateTime(
      Temporal.PlainTime.from(time),
    );
    // Preserve the precise selection (including the second occurrence of a
    // repeated hour) when submitting an unchanged, minute-resolution picker.
    const original = value?.toZonedDateTimeISO(timeZone).toPlainDateTime();
    const instant =
      value &&
      original
        ?.round({ smallestUnit: 'minute', roundingMode: 'trunc' })
        .equals(local)
        ? value
        : local
            .toZonedDateTime(timeZone, { disambiguation: 'compatible' })
            .toInstant();
    if (instant.epochNanoseconds < 0n) return 'early';
    if (Temporal.Instant.compare(instant, max) > 0) return 'future';
    return instant;
  } catch {
    return 'invalid';
  }
}

export function ZonedInstant({
  instant,
  timeZone,
}: {
  instant: Temporal.Instant;
  timeZone: string;
}) {
  const { locale } = useIntl();
  const viewer = resolveTimeZone();
  function local(zone: string) {
    return (
      <time data-i18n-exempt dateTime={instant.toString()}>
        <FormattedMessage
          {...zonedMessage}
          values={{
            time: formatInstant(instant, {
              locale,
              timeZone: zone,
              style: 'dateTime',
            }),
            zone,
          }}
        />
      </time>
    );
  }
  return viewer === timeZone ? (
    local(timeZone)
  ) : (
    <FormattedMessage
      {...localMessage}
      values={{ orgTime: local(timeZone), viewerTime: local(viewer) }}
    />
  );
}

const inputClass =
  'mt-1 block min-h-(--tactus-min-target) w-full min-w-0 rounded-md border border-line bg-bg px-3 py-2 aria-invalid:border-danger';

export function AsOfPicker({
  timeZone,
  max,
  value,
  onSubmit,
  onChange,
  submitLabel = messages.submit,
  submitDisabled = false,
}: {
  timeZone: string;
  max: Temporal.Instant | Clock;
  value: Temporal.Instant | null;
  onSubmit: (instant: Temporal.Instant) => void;
  onChange?: (instant: Temporal.Instant | null) => void;
  submitLabel?: MessageDescriptor;
  submitDisabled?: boolean;
}) {
  const limit = () => ('now' in max ? max.now() : max);
  const current = limit();
  const initial = (value ?? current).toZonedDateTimeISO(timeZone);
  const [date, setDate] = useState(initial.toPlainDate().toString());
  const [time, setTime] = useState(
    initial.toPlainTime().toString({ smallestUnit: 'minute' }),
  );
  const [submitted, setSubmitted] = useState(false);
  function update(date: string, time: string) {
    setDate(date);
    setTime(time);
    if (onChange) {
      const instant = pickerInstant(date, time, timeZone, limit(), value);
      onChange(typeof instant === 'string' ? null : instant);
    }
  }
  const result = pickerInstant(date, time, timeZone, current, value);
  const error = typeof result === 'string' && submitted;
  const hint = useId();
  return (
    <form
      className="space-y-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (submitDisabled) return;
        // A minute that was in the future when the picker opened may have passed.
        const selected = pickerInstant(date, time, timeZone, limit(), value);
        if (typeof selected === 'string') {
          setSubmitted(true);
          onChange?.(null);
        } else onSubmit(selected);
      }}
    >
      <p className="text-muted">
        <FormattedMessage
          {...zoneMessage}
          values={{ zone: <bdi data-i18n-exempt>{timeZone}</bdi> }}
        />
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="min-w-0 font-medium">
          <FormattedMessage {...messages.date} />
          <input
            className={inputClass}
            type="date"
            required
            aria-describedby={hint}
            aria-invalid={error}
            value={date}
            onChange={(event) => {
              update(event.target.value, time);
            }}
          />
        </label>
        <label className="min-w-0 font-medium">
          <FormattedMessage {...messages.time} />
          <input
            className={inputClass}
            type="time"
            required
            aria-describedby={hint}
            aria-invalid={error}
            value={time}
            onChange={(event) => {
              update(date, event.target.value);
            }}
          />
        </label>
      </div>
      <div
        id={hint}
        aria-live="polite"
        className="text-sm text-balance text-muted"
      >
        {typeof result !== 'string' ? (
          <ZonedInstant instant={result} timeZone={timeZone} />
        ) : (
          submitted && (
            <p className="text-danger">
              <FormattedMessage {...messages[result]} />
            </p>
          )
        )}
      </div>
      <Button className="w-full" type="submit" disabled={submitDisabled}>
        <FormattedMessage {...submitLabel} />
      </Button>
    </form>
  );
}
