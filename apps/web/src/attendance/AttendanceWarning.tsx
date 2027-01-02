import type { AttendanceAcknowledgement } from '@tactus/domain';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { FormattedMessage } from 'react-intl';
import { Button } from '../components/ui/button.tsx';
import { warning } from './messages.ts';

interface Props {
  binding: Readonly<AttendanceAcknowledgement>;
  /** Authorized display text for this proposal and its current decision. */
  proposal: string;
  reason: string;
  onContinue: (
    ack: AttendanceAcknowledgement,
  ) => Promise<'completed' | 'unavailable'>;
  onClose: () => void;
}

// A replacement never inherits a pending or retryable submission.
export function AttendanceWarning(props: Props) {
  const { operationId, decisionId } = props.binding;
  return <Prompt key={operationId + ':' + decisionId} {...props} />;
}

function Prompt({ binding, proposal, reason, onContinue, onClose }: Props) {
  const title = useId();
  const description = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const [state, setState] = useState<
    'ready' | 'busy' | 'retry' | 'unavailable'
  >('ready');

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  async function proceed() {
    const dialog = ref.current;
    if (!dialog?.open || submitting.current || state === 'unavailable') return;
    const stillOpen = () => dialog === ref.current && dialog.open;
    submitting.current = true;
    setState('busy');
    let result;
    try {
      result = await onContinue({
        operationId: binding.operationId,
        decisionId: binding.decisionId,
      });
    } catch {
      if (stillOpen()) {
        submitting.current = false;
        setState('retry');
      }
      return;
    }
    if (!stillOpen()) return;
    if (result === 'completed') dialog.close();
    else {
      setState('unavailable');
      dialog.querySelector('button')?.focus();
    }
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={title}
      aria-describedby={description}
      className="m-auto w-[calc(100%-2rem)] max-w-lg space-y-4 rounded-lg border border-line/25 bg-bg p-5 text-fg shadow-lg backdrop:bg-fg/40 sm:p-6"
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const controls = event.currentTarget.querySelectorAll('button');
        const first = controls.item(0);
        const last = controls.item(controls.length - 1);
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }}
    >
      <h2 className="text-xl font-bold text-warning" id={title}>
        <FormattedMessage {...warning.title} />
      </h2>
      <div id={description} className="space-y-3 wrap-anywhere">
        <p className="font-semibold" data-i18n-exempt>
          {proposal}
        </p>
        <p
          className="rounded-md border-s-4 border-warning bg-surface p-3"
          data-i18n-exempt
        >
          {reason}
        </p>
        <p>
          <FormattedMessage {...warning.explanation} />
        </p>
      </div>
      {state === 'retry' || state === 'unavailable' ? (
        <p role="alert" className="text-danger">
          <FormattedMessage
            {...(state === 'retry' ? warning.uncertain : warning.changed)}
          />
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="outline" onClick={() => ref.current?.close()}>
          <FormattedMessage
            {...(state === 'ready' ? warning.cancel : warning.close)}
          />
        </Button>
        {state !== 'unavailable' && (
          <Button
            aria-live="polite"
            aria-disabled={state === 'busy'}
            onClick={() => void proceed()}
          >
            <FormattedMessage
              {...(state === 'retry'
                ? warning.retry
                : state === 'busy'
                  ? warning.busy
                  : warning.proceed)}
            />
          </Button>
        )}
      </div>
    </dialog>
  );
}
