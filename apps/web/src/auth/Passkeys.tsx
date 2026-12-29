import { startRegistration } from '@simplewebauthn/browser';
import type { components, Problem } from '@tactus/api-client';
import { Temporal } from '@tactus/clock';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { FormattedMessage, useIntl } from 'react-intl';
import { useApi } from '../app/context.ts';
import { isProblem } from '../app/health.ts';
import { ProblemNotice } from '../components/ProblemNotice.tsx';
import { Button } from '../components/ui/button.tsx';
import { formatInstant } from '../format/index.ts';
import { resolveTimeZone } from '../i18n/locale.ts';
import { PageHeading } from '../shell/PageHeading.tsx';
import { messages } from './messages.ts';
import { cancelled } from './passkey-prompt.ts';
import { useSession } from './session.ts';
import { SignOut } from './SignOut.tsx';

type Key = components['schemas']['PasskeySummary'];

function requestFailure(error: unknown): Problem | 'offline' {
  return isProblem(error) ? error : 'offline';
}

function KeyLabel({ item }: { item: Key }) {
  const { locale } = useIntl();
  const session = useSession();
  return (
    <div>
      <p className="font-medium">
        {item.name ? (
          <bdi data-i18n-exempt>{item.name}</bdi>
        ) : (
          <FormattedMessage {...messages.unnamed} />
        )}
      </p>
      <time
        data-i18n-exempt
        className="text-sm text-muted"
        dateTime={item.createdAt}
      >
        {formatInstant(Temporal.Instant.from(item.createdAt), {
          locale,
          timeZone: resolveTimeZone(session?.person.timeZone),
          style: 'date',
        })}
      </time>
    </div>
  );
}

export function Passkeys() {
  const api = useApi();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | 'offline' | 'failed'>();
  const [selected, setSelected] = useState<Key>();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Keep personal labels local to the mounted account screen.
  const [keys, setKeys] = useState<Key[]>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api
      .GET('/api/v1/passkeys', { signal })
      .then(({ data, error }) => {
        if (signal.aborted) return;
        if (data) setKeys(data.items);
        else setError(requestFailure(error));
      })
      .catch(() => {
        if (!signal.aborted) setError('offline');
      });
    return () => {
      controller.abort();
    };
  }, [api]);

  async function add() {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const options = await api.POST('/api/v1/passkeys/registration-options');
      if (!options.data) {
        setError(requestFailure(options.error));
        return;
      }
      const response = await startRegistration({
        optionsJSON: options.data,
      }).catch((cause: unknown) => {
        if (!cancelled(cause)) setError('failed');
        return null;
      });
      if (!response) return;
      const saved = await api.POST('/api/v1/passkeys', {
        body: { response, ...(name.trim() ? { name: name.trim() } : {}) },
      });
      if (!saved.data) {
        setError(requestFailure(saved.error));
        return;
      }
      setName('');
      const key = saved.data;
      setKeys((current) => [...(current ?? []), key]);
    } catch {
      setError('offline');
    } finally {
      setBusy(false);
      field.current?.focus();
    }
  }

  async function remove() {
    if (!selected || busy) return;
    setBusy(true);
    setError(undefined);
    dialog.current?.close();
    try {
      const { response, error } = await api.DELETE(
        '/api/v1/passkeys/{passkeyId}',
        {
          params: { path: { passkeyId: selected.id } },
        },
      );
      if (response.status !== 204) {
        const failure = requestFailure(error);
        setError(failure);
        if (
          response.status !== 404 ||
          failure === 'offline' ||
          failure.status !== 404 ||
          failure.type !== 'https://jointactus.com/problems/not-found'
        )
          return;
      }
      setKeys((current) => current?.filter((key) => key.id !== selected.id));
    } catch {
      setError('offline');
    } finally {
      setBusy(false);
      field.current?.focus();
    }
  }

  return (
    <div className="mt-10 space-y-6">
      <PageHeading />
      <p>
        <FormattedMessage {...messages.passkeyHint} />
      </p>
      {typeof PublicKeyCredential === 'undefined' ? (
        <p>
          <FormattedMessage {...messages.unavailable} />
        </p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <label className="block font-medium" htmlFor="passkey-name">
            <FormattedMessage {...messages.label} />
          </label>
          <div className="flex flex-wrap gap-3">
            <input
              ref={field}
              id="passkey-name"
              className="min-h-(--tactus-min-target) min-w-0 grow rounded-md border border-line bg-bg px-3 py-2"
              maxLength={60}
              value={name}
              readOnly={busy}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
            <Button
              type="submit"
              className="max-sm:w-full"
              disabled={busy || !keys}
            >
              <FormattedMessage {...messages.add} />
            </Button>
          </div>
        </form>
      )}
      <div aria-live="polite" className="text-danger">
        {typeof error === 'object' ? (
          <ProblemNotice problem={error} />
        ) : error ? (
          <FormattedMessage {...messages[error]} />
        ) : null}
      </div>
      {keys?.length ? (
        <ul className="divide-y divide-line/25 rounded-lg border border-line/40">
          {keys.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 p-4"
            >
              <KeyLabel item={item} />
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setSelected(item);
                  dialog.current?.showModal();
                }}
              >
                <FormattedMessage {...messages.remove} />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        (keys || !error) && (
          <p className="text-muted">
            <FormattedMessage
              {...(!keys ? messages.loading : messages.empty)}
            />
          </p>
        )
      )}
      <dialog
        ref={dialog}
        aria-labelledby="confirm-title"
        onClose={() => {
          setSelected(undefined);
        }}
        className="m-auto w-[calc(100%-2rem)] max-w-md space-y-4 rounded-lg border border-line/40 bg-bg p-6 text-fg backdrop:bg-black/50"
      >
        <h2 id="confirm-title" className="text-xl font-bold">
          <FormattedMessage {...messages.confirm} />
        </h2>
        {selected && <KeyLabel item={selected} />}
        <p>
          <FormattedMessage {...messages.confirmHint} />
        </p>
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="outline" onClick={() => dialog.current?.close()}>
            <FormattedMessage {...messages.cancel} />
          </Button>
          <Button onClick={() => void remove()}>
            <FormattedMessage {...messages.remove} />
          </Button>
        </div>
      </dialog>
      <Button asChild variant="link">
        <Link to="/">
          <FormattedMessage {...messages.home} />
        </Link>
      </Button>
      <SignOut />
    </div>
  );
}
