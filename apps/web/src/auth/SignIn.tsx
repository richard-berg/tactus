import { startAuthentication } from '@simplewebauthn/browser';
import { cancelled } from './passkey-prompt.ts';
import type { components, Problem } from '@tactus/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearch } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { FormattedMessage, type MessageDescriptor } from 'react-intl';
import { useApi } from '../app/context.ts';
import { isProblem } from '../app/health.ts';
import { ProblemNotice } from '../components/ProblemNotice.tsx';
import { Button } from '../components/ui/button.tsx';
import { normalizeCode, safeNext } from './input.ts';
import { messages } from './messages.ts';
import { sessionQuery } from './session.ts';

const sentMessage: MessageDescriptor = messages.sent;

type Failure =
  | 'offline'
  | 'invalid'
  | 'failed'
  | { problem: Problem; retryAfter: string | null };

export function SignIn({ email }: { email?: string }) {
  const api = useApi();
  const router = useRouter();
  const signIn = router.options.context.signIn;
  const queryClient = useQueryClient();
  const { next } = useSearch({ strict: false });
  const search = next === undefined ? {} : { next: safeNext(next) };
  const codeStep = email !== undefined;
  const [value, setValue] = useState('');
  const [failure, setFailure] = useState<Failure>();
  const [pending, setPending] = useState<
    'send' | 'verify' | 'resend' | 'passkey'
  >();
  const field = useRef<HTMLInputElement>(null);
  const busy = pending !== undefined;

  function fail(problem: unknown, response?: Response) {
    setFailure(
      !isProblem(problem)
        ? 'offline'
        : problem.type.endsWith('/invalid-code')
          ? 'invalid'
          : {
              problem,
              retryAfter: response?.headers.get('Retry-After') ?? null,
            },
    );
    field.current?.focus();
  }

  async function signedIn(data: components['schemas']['SessionInfo']) {
    signIn.setAddress(undefined);
    queryClient.clear();
    queryClient.setQueryData(sessionQuery(api).queryKey, data);
    await router.navigate({ href: safeNext(next), replace: true });
  }

  async function passkey() {
    if (busy) return;
    setPending('passkey');
    setFailure(undefined);
    try {
      const options = await api.POST('/api/v1/auth/passkey/options');
      if (!options.data) {
        fail(options.error, options.response);
        return;
      }
      const response = await startAuthentication({
        optionsJSON: options.data,
      }).catch((error: unknown) => {
        if (!cancelled(error)) setFailure('failed');
        return null;
      });
      if (!response) return;
      const result = await api.POST('/api/v1/auth/passkey/verify', {
        body: { response },
      });
      if (!result.data) {
        fail(result.error, result.response);
        return;
      }
      await signedIn(result.data);
    } catch {
      fail(undefined);
    } finally {
      setPending(undefined);
    }
  }

  async function submit(resend = false) {
    if (busy) return;
    setFailure(undefined);
    setPending(resend ? 'resend' : codeStep ? 'verify' : 'send');
    try {
      if (email === undefined || resend) {
        const address = email ?? value.trim();
        const { response, error } = await api.POST('/api/v1/auth/email-code', {
          body: { email: address },
        });
        if (
          response.status === 422 ||
          response.status === 429 ||
          response.status >= 500
        ) {
          fail(error, response);
        } else if (resend) {
          setValue('');
          field.current?.focus();
        } else {
          signIn.setAddress(address);
          await router.navigate({ to: '/sign-in/code', search });
        }
        return;
      }
      const { data, error, response } = await api.POST(
        '/api/v1/auth/email-code/verify',
        {
          body: { email, code: value },
        },
      );
      if (!data) {
        fail(error, response);
        return;
      }
      await signedIn(data);
    } catch {
      fail(undefined);
    } finally {
      setPending(undefined);
    }
  }

  return (
    <form
      className="mx-auto mt-12 flex max-w-md flex-col gap-5 wrap-anywhere"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <header className="space-y-2">
        <h1 className="text-2xl font-bold">
          <FormattedMessage {...(codeStep ? messages.check : messages.title)} />
        </h1>
        <p>
          {codeStep ? (
            <FormattedMessage
              {...sentMessage}
              values={{ email: <bdi data-i18n-exempt>{email}</bdi> }}
            />
          ) : (
            <FormattedMessage {...messages.intro} />
          )}
        </p>
      </header>
      <div>
        <label className="mb-2 block font-medium" htmlFor="sign-in-field">
          <FormattedMessage {...(codeStep ? messages.code : messages.email)} />
        </label>
        <input
          id="sign-in-field"
          className="min-h-(--tactus-min-target) w-full min-w-0 rounded-md border border-line bg-bg px-3 py-2 aria-invalid:border-danger"
          ref={field}
          required
          readOnly={busy}
          type={codeStep ? 'text' : 'email'}
          autoComplete={codeStep ? 'one-time-code' : 'email'}
          inputMode={codeStep ? 'numeric' : 'email'}
          pattern={codeStep ? '[0-9]*' : undefined}
          maxLength={codeStep ? 6 : 254}
          aria-invalid={
            failure === 'invalid' ||
            (typeof failure === 'object' && failure.problem.status === 422)
          }
          aria-describedby={codeStep ? 'auth-error auth-hint' : 'auth-error'}
          value={value}
          onPaste={(event) => {
            if (!codeStep || busy) return;
            event.preventDefault();
            setValue(normalizeCode(event.clipboardData.getData('text')));
            setFailure(undefined);
          }}
          onChange={(event) => {
            setValue(
              codeStep ? normalizeCode(event.target.value) : event.target.value,
            );
            setFailure(undefined);
          }}
        />
        <div id="auth-error" aria-live="polite" className="mt-2 text-danger">
          {typeof failure === 'object' ? (
            <ProblemNotice {...failure} />
          ) : (
            failure && <FormattedMessage {...messages[failure]} />
          )}
        </div>
        {codeStep && (
          <p id="auth-hint" className="text-sm text-muted">
            <FormattedMessage {...messages.hint} />
          </p>
        )}
      </div>
      <Button type="submit" disabled={busy}>
        <FormattedMessage
          {...(pending === 'verify'
            ? messages.verifying
            : pending === 'send'
              ? messages.sending
              : codeStep
                ? messages.title
                : messages.send)}
        />
      </Button>
      {!codeStep && typeof PublicKeyCredential !== 'undefined' && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void passkey()}
        >
          <FormattedMessage
            {...(pending === 'passkey'
              ? messages.verifying
              : messages.usePasskey)}
          />
        </Button>
      )}
      {codeStep && (
        <>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void submit(true)}
          >
            <FormattedMessage
              {...(pending === 'resend' ? messages.sending : messages.resend)}
            />
          </Button>
          <Button
            variant="link"
            disabled={busy}
            onClick={() =>
              void router.navigate({ to: '/sign-in', search, replace: true })
            }
          >
            <FormattedMessage {...messages.different} />
          </Button>
        </>
      )}
    </form>
  );
}
