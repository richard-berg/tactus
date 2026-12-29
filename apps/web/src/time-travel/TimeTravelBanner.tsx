import { useId, useRef, useState } from 'react';
import { type MessageDescriptor, FormattedMessage } from 'react-intl';
import { useClock } from '../app/context.ts';
import { Button } from '../components/ui/button.tsx';
import { ErrorPage } from '../routes/ErrorPage.tsx';
import { useCan, useOrg } from '../org/index.ts';
import { AsOfPicker, ZonedInstant } from './AsOfPicker.tsx';
import { useSelection, useTimeTravel } from './hooks.ts';
import { messages } from './messages.ts';
import type { Snapshot } from './state.ts';
const endedMessage: MessageDescriptor = messages.ended;
const viewingMessage: MessageDescriptor = messages.viewing;

export function TimeTravelAnnouncement({
  initialVersion,
  selection: { version, asOf, refused },
}: {
  initialVersion: number;
  selection: Snapshot;
}) {
  return (
    <div aria-live="polite" className="sr-only">
      {initialVersion !== version && !refused && (
        <FormattedMessage {...(asOf ? messages.entered : messages.exited)} />
      )}
    </div>
  );
}

export function TimeTravelBanner() {
  const org = useOrg();
  const canRead = useCan('admin:read');
  const clock = useClock();
  const { asOf, applied, enter, exit } = useTimeTravel();
  const { state, notice, mismatch } = useSelection(org.id);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [open, setOpen] = useState(false);
  if (!canRead && !notice && !asOf) return null;
  return (
    <div
      className={
        asOf || notice
          ? 'flex flex-wrap items-center gap-3 border-b border-line/25 bg-surface px-4 py-3 lg:px-8'
          : 'flex justify-end px-4 pt-2 lg:px-8'
      }
    >
      {notice && (
        <>
          <p role="status" className="grow">
            <FormattedMessage
              {...endedMessage}
              values={{ reason: <FormattedMessage {...notice} /> }}
            />
          </p>
          <Button
            size="sm"
            variant="link"
            onClick={() => {
              state.dismiss(org.id);
            }}
          >
            <FormattedMessage {...messages.dismiss} />
          </Button>
        </>
      )}
      {asOf && (
        <p className="min-w-0 flex-1 basis-64 font-medium">
          {mismatch ? (
            <span role="alert" className="text-danger">
              <FormattedMessage {...messages.mismatch} />
            </span>
          ) : applied ? (
            <FormattedMessage
              {...viewingMessage}
              values={{
                org: (
                  <bdi data-i18n-exempt className="font-bold">
                    {org.name}
                  </bdi>
                ),
                instant: (
                  <ZonedInstant instant={applied} timeZone={org.timeZone} />
                ),
              }}
            />
          ) : (
            <FormattedMessage {...messages.applying} />
          )}
        </p>
      )}
      {canRead && (
        <Button
          size="sm"
          variant="outline"
          aria-haspopup="dialog"
          onClick={() => {
            setOpen(true);
            dialog.current?.showModal();
          }}
        >
          <FormattedMessage {...(asOf ? messages.change : messages.open)} />
        </Button>
      )}
      {asOf && (
        <Button size="sm" onClick={exit}>
          <FormattedMessage {...messages.exit} />
        </Button>
      )}
      <dialog
        className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-lg bg-bg p-6 text-fg shadow-lg backdrop:bg-fg/40"
        aria-labelledby={title}
        ref={dialog}
        onKeyDown={(event) => {
          // Keep Tab inside the picker even at Chromium's browser-chrome boundary.
          if (event.key !== 'Tab') return;
          const buttons = event.currentTarget.querySelectorAll('button');
          const first = buttons.item(0);
          const last = buttons.item(buttons.length - 1);
          if (event.target === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
          }
        }}
        onClose={() => {
          setOpen(false);
        }}
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-bold" id={title}>
            <FormattedMessage {...messages.title} />
          </h2>
          <Button
            size="sm"
            variant="link"
            onClick={() => dialog.current?.close()}
          >
            <FormattedMessage {...messages.cancel} />
          </Button>
        </div>
        {open && (
          <AsOfPicker
            timeZone={org.timeZone}
            max={clock}
            value={asOf}
            onSubmit={(instant) => {
              dialog.current?.close();
              enter(instant);
            }}
          />
        )}
      </dialog>
    </div>
  );
}

export function TimeTravelError({
  orgId,
  mismatch,
  reloadOnExit,
}: {
  orgId: string;
  mismatch: boolean;
  reloadOnExit: boolean;
}) {
  const { state, asOf } = useSelection(orgId);
  if (!asOf && !mismatch) return <ErrorPage />;
  return (
    <main className="space-y-4 p-8">
      <p role="alert">
        <FormattedMessage
          {...(mismatch ? messages.mismatch : messages.unavailable)}
        />
      </p>
      <Button
        onClick={() => {
          state.clear(orgId);
          if (reloadOnExit) window.location.reload();
        }}
      >
        <FormattedMessage {...messages.exit} />
      </Button>
    </main>
  );
}
