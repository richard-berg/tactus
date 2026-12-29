import { Temporal } from '@tactus/clock';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { FormattedMessage, useIntl, type MessageDescriptor } from 'react-intl';
import { ProblemNotice } from '../components/ProblemNotice.tsx';
import { formatInstant } from '../format/index.ts';
import { useOrg } from '../org/index.ts';
import { PageError } from '../shell/Shell.tsx';
import { outbox } from './messages.ts';
import { EvaluationError } from './queries.ts';

export const fieldClass =
  'mt-1 block w-full min-w-0 min-h-(--tactus-min-target) rounded-md border border-line bg-bg px-3 py-2 font-normal aria-invalid:border-danger';

export function MailTime({ at }: { at: string }) {
  const { locale } = useIntl();
  const { timeZone } = useOrg();
  return (
    <time data-i18n-exempt dateTime={at}>
      {formatInstant(Temporal.Instant.from(at), {
        locale,
        timeZone,
        style: 'dateTime',
      })}
    </time>
  );
}

export function Loading() {
  return (
    <p role="status" className="mt-4 text-muted">
      <FormattedMessage {...outbox.loading} />
    </p>
  );
}

export function Failure({ error }: { error: unknown }) {
  if (error instanceof EvaluationError && error.problem)
    return (
      <div role="alert">
        <ProblemNotice problem={error.problem} />
      </div>
    );
  return <PageError error={error} />;
}

export function Dialog({
  title,
  onClose,
  children,
}: {
  title: MessageDescriptor;
  onClose: () => void;
  children: ReactNode;
}) {
  const label = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby={label}
      className="m-auto w-[calc(100%-2rem)] max-w-lg space-y-3 rounded-lg border border-line/25 bg-bg p-4 text-fg shadow-lg backdrop:bg-fg/40 sm:space-y-4 sm:p-6"
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        // Chromium otherwise tabs into browser chrome at the ends of a native dialog.
        const controls = event.currentTarget.querySelectorAll<HTMLElement>(
          'button:enabled, input:enabled, select:enabled, a[href]',
        );
        const first = controls.item(0);
        const last = controls.item(controls.length - 1);
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
    >
      <h2 className="text-xl font-bold" id={label}>
        <FormattedMessage {...title} />
      </h2>
      {children}
    </dialog>
  );
}
