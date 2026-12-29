import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, hkdfSync } from 'node:crypto';
import { z } from '@hono/zod-openapi';
import { displayName } from '@tactus/domain';
import { MailSendError } from '@tactus/mail';

import { passkey, PASSKEY_ERROR_CODES } from '@better-auth/passkey';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import {
  assertionBody,
  registrationBody,
  creationOptions,
  isNoneAttestation,
  requestOptions,
  passkeySummary,
} from './passkeys.ts';
import { betterAuth } from 'better-auth/minimal';
import { emailOTP } from 'better-auth/plugins';
import type { Actor, AppDeps, RequestContext } from '../context.ts';
import { createAuthAdapter } from './adapter.ts';
import { renderSignInCode } from './email.ts';
import { withAuthScope } from './scope.ts';

export const SessionInfoSchema = z
  .object({
    person: z.object({
      id: z.uuid(),
      email: z.email(),
      displayName: z.string(),
      locale: z.string().nullable(),
      timeZone: z.string().nullable(),
    }),
    session: z.object({
      id: z.uuid(),
      expiresAt: z.iso.datetime(),
    }),
  })
  .openapi('SessionInfo');

export type SessionInfo = z.infer<typeof SessionInfoSchema>;

interface Operation {
  failed: boolean;
}

const anonymous: Actor = { kind: 'anonymous' };
const DAY = 86_400;

export function createAuth(deps: AppDeps) {
  const secure = new URL(deps.appOrigin).protocol === 'https:';
  const cookieName = secure ? '__Host-tactus_session' : 'tactus_session';
  const challengeName = secure ? '__Host-tactus_passkey' : 'tactus_passkey';
  const operations = new AsyncLocalStorage<Operation>();
  const otpKey = hkdfSync(
    'sha256',
    deps.auth.secret,
    '',
    'tactus sign-in otp',
    32,
  );

  const service = createAuthAdapter(
    {
      ...deps,
      displayName,
      signInIdentifier: (email) =>
        'sign-in-otp:' +
        createHmac('sha256', otpKey).update(email).digest('hex'),
    },
    (options) =>
      betterAuth({
        database: options.database,
        verification: options.verification,
        baseURL: deps.appOrigin,
        secret: deps.auth.secret,
        trustedOrigins: [deps.appOrigin],
        emailAndPassword: { enabled: false },
        rateLimit: { enabled: false },
        telemetry: { enabled: false },

        // Better Auth catches some adapter failures internally, including
        // sign-out failures. Never forward its messages or arguments.
        logger: {
          level: 'error',
          log(level) {
            if (level === 'error') {
              const operation = operations.getStore();
              if (operation) operation.failed = true;
            }
          },
        },

        user: {
          additionalFields: {
            locale: { type: 'string', required: false, input: false },
            timeZone: { type: 'string', required: false, input: false },
          },
        },

        session: {
          expiresIn: 30 * DAY,
          updateAge: DAY,
          cookieCache: { enabled: false },
        },

        advanced: {
          database: options.advanced.database,
          ipAddress: { disableIpTracking: true },
          // Supply the complete cookie name ourselves. Automatic secure
          // prefixing would otherwise add __Secure-.
          useSecureCookies: false,
          cookies: {
            passkey_challenge: {
              name: challengeName,
              attributes: {
                httpOnly: true,
                sameSite: 'lax',
                path: '/',
                secure,
              },
            },
            session_token: {
              name: cookieName,
              attributes: {
                httpOnly: true,
                sameSite: 'lax',
                path: '/',
                secure,
              },
            },
          },
        },

        plugins: [
          passkey({
            rpID: new URL(deps.appOrigin).hostname,
            rpName: 'Tactus',
            origin: deps.appOrigin,
            authenticatorSelection: {
              residentKey: 'required',
              requireResidentKey: true,
              userVerification: 'preferred',
            },
            registration: {
              afterVerification({ verification, clientData }) {
                // SimpleWebAuthn derives this canonical base64url ID from
                // authenticator data. Check it before the plugin persists it.
                const id = verification.registrationInfo?.credential.id;
                if (
                  !id ||
                  id !== clientData.id ||
                  id !== clientData.rawId ||
                  Buffer.byteLength(id, 'base64url') > 1023
                )
                  throw APIError.from(
                    'BAD_REQUEST',
                    PASSKEY_ERROR_CODES.FAILED_TO_VERIFY_REGISTRATION,
                  );
              },
            },
            advanced: { webAuthnChallengeCookie: 'passkey_challenge' },
          }),
          emailOTP({
            otpLength: 6,
            expiresIn: 600,
            allowedAttempts: 5,
            disableSignUp: true,
            storeOTP: 'hashed',
            resendStrategy: 'rotate',

            async sendVerificationOTP({ email, otp, type }, endpoint) {
              if (type !== 'sign-in' || !endpoint) {
                throw new Error('unexpected auth mail operation');
              }

              const found =
                await endpoint.context.internalAdapter.findUserByEmail(email);
              if (!found) return;

              const { locale } = z
                .object({ locale: z.string().nullish() })
                .parse(found.user);

              const message = renderSignInCode({
                code: otp,
                locale: locale ?? null,
              });

              try {
                await deps.mail.send({
                  origin: { kind: 'platform', purpose: 'auth' },
                  stream: 'transactional',
                  from: deps.auth.mailFrom,
                  to: [{ address: found.user.email }],
                  headers: { 'Auto-Submitted': 'auto-generated' },
                  ...message,
                });
              } catch (error) {
                // The mail provider owns the sanitized warning.
                if (!(error instanceof MailSendError)) throw error;
              }
            },
          }),
        ],
      }),
  );
  const auth = service.auth;

  async function scoped<T>(
    ctx: RequestContext,
    actor: Actor,
    work: (operation: Operation) => Promise<T>,
    readOnly = false,
  ): Promise<T> {
    const operation: Operation = { failed: false };

    return withAuthScope(deps, { ...ctx, readOnly }, actor, () =>
      operations.run(operation, async () => {
        const result = await work(operation);
        if (operation.failed) throw new Error('auth operation failed');
        return result;
      }),
    );
  }

  function sessionCookie(headers: Headers): string | undefined {
    return headers
      .getSetCookie()
      .find((value) => value.startsWith(`${cookieName}=`));
  }

  async function readSession(headers: Headers, readOnly = false) {
    const result = await auth.api.getSession({
      headers,
      query: { disableRefresh: readOnly },
      returnHeaders: true,
    });

    const current = result.response;
    if (!current?.user.emailVerified) {
      return { info: null, cookie: sessionCookie(result.headers) };
    }

    const { user, session } = current;
    const info: SessionInfo = {
      person: {
        id: user.id,
        email: user.email,
        displayName: user.name,
        locale: user.locale ?? null,
        timeZone: user.timeZone ?? null,
      },
      session: {
        id: session.id,
        expiresAt: session.expiresAt.toISOString(),
      },
    };

    return { info, cookie: sessionCookie(result.headers) };
  }

  async function checkedSession(
    headers: Headers,
    sessionId: string,
    personId: string,
  ) {
    const cookie = sessionCookie(headers);
    const pair = cookie?.split(';', 1)[0];
    if (!cookie || !pair) throw new Error('missing auth session cookie');
    const { info } = await readSession(new Headers({ cookie: pair }));
    if (!info || info.session.id !== sessionId || info.person.id !== personId)
      throw new Error('inconsistent auth session');
    return { info, cookie };
  }

  function challengeCookie(headers: Headers) {
    const cookie = headers
      .getSetCookie()
      .find((value) => value.startsWith(challengeName + '='));
    if (!cookie) throw new Error('missing passkey cookie');
    return cookie;
  }

  // The plugin rechecks the session after the request middleware's lookup.
  function passkeySessionFailure(error: unknown) {
    if (
      error instanceof APIError &&
      (error.body?.code === 'SESSION_NOT_FRESH' ||
        (error.status === 'UNAUTHORIZED' &&
          error.body?.code === 'UNAUTHORIZED'))
    )
      return undefined;
    throw error;
  }

  function startRegistration(ctx: RequestContext, headers: Headers) {
    return scoped(ctx, ctx.actor, () =>
      service.runPasskey('registerOptions', async () => {
        const result = await auth.api.generatePasskeyRegistrationOptions({
          headers,
          returnHeaders: true,
        });
        return {
          options: creationOptions.parse(result.response),
          cookie: challengeCookie(result.headers),
        };
      }),
    ).catch(passkeySessionFailure);
  }

  function startAuthentication(ctx: RequestContext) {
    return scoped(ctx, anonymous, () =>
      service.runPasskey('signInOptions', async () => {
        const result = await auth.api.generatePasskeyAuthenticationOptions({
          headers: new Headers(),
          returnHeaders: true,
        });
        return {
          options: requestOptions.parse(result.response),
          cookie: challengeCookie(result.headers),
        };
      }),
    );
  }

  // Invalid assertions are normal outcomes. Commit consumption of the one-use
  // challenge, but roll back unexpected failures and any incomplete session.
  function rejected(error: unknown, operation: Operation) {
    if (
      !(error instanceof APIError) ||
      (error.status !== 'BAD_REQUEST' && error.status !== 'UNAUTHORIZED') ||
      ![
        'PASSKEY_NOT_FOUND',
        'CHALLENGE_NOT_FOUND',
        'FAILED_TO_VERIFY_REGISTRATION',
        'YOU_ARE_NOT_ALLOWED_TO_REGISTER_THIS_PASSKEY',
        'AUTHENTICATION_FAILED',
      ].includes(String(error.body?.code))
    )
      throw error;
    operation.failed = false;
    return null;
  }

  // Use Better Auth's cookie verifier and atomic challenge consumption even
  // when the input cannot safely be sent to the passkey plugin.
  const readChallenge = createAuthMiddleware((c) =>
    c.getSignedCookie(challengeName, deps.auth.secret),
  );

  function finishRegistration(
    ctx: RequestContext,
    headers: Headers,
    body: z.infer<typeof registrationBody>,
  ) {
    return scoped(ctx, ctx.actor, (operation) =>
      service.runPasskey('register', async (state) => {
        if (!isNoneAttestation(body.response.response.attestationObject)) {
          const identifier = await readChallenge({ headers });
          if (identifier) {
            const { internalAdapter } = await auth.$context;
            await internalAdapter.consumeVerificationValue(identifier);
          }
          return null;
        }
        try {
          const result = await auth.api.verifyPasskeyRegistration({
            headers,
            body,
          });
          if (!state.key) return null;
          return passkeySummary(result);
        } catch (error) {
          if (state.key) throw error;
          return rejected(error, operation);
        }
      }),
    ).catch(passkeySessionFailure);
  }

  function finishAuthentication(
    ctx: RequestContext,
    headers: Headers,
    body: z.infer<typeof assertionBody>,
  ) {
    return scoped(ctx, anonymous, (operation) =>
      service.runPasskey('signIn', async (state) => {
        try {
          const { authenticatorAttachment, response, ...credential } =
            body.response;
          const { userHandle, ...assertion } = response;
          const result = await auth.api.verifyPasskeyAuthentication({
            headers,
            body: {
              response: {
                ...credential,
                clientExtensionResults: {},
                ...(authenticatorAttachment ? { authenticatorAttachment } : {}),
                response: {
                  ...assertion,
                  ...(userHandle ? { userHandle } : {}),
                },
              },
            },
            returnHeaders: true,
          });
          const { session, user } = result.response;
          if (
            !state.issued ||
            session.id !== state.issued.id ||
            user.id !== state.issued.personId
          )
            throw new Error('inconsistent passkey session');
          return await checkedSession(result.headers, session.id, user.id);
        } catch (error) {
          if (state.advanced || state.issued) throw error;
          return rejected(error, operation);
        }
      }),
    );
  }

  function listPasskeys(ctx: RequestContext, headers: Headers) {
    return scoped(
      ctx,
      ctx.actor,
      () =>
        service.runPasskey('list', async () => {
          const keys = await auth.api.listPasskeys({ headers });
          return keys.map(passkeySummary);
        }),
      true,
    ).catch(passkeySessionFailure);
  }

  function deletePasskey(ctx: RequestContext, headers: Headers, id: string) {
    return scoped(ctx, ctx.actor, () =>
      service.runPasskey('delete', async () => {
        try {
          await auth.api.deletePasskey({ headers, body: { id } });
          return true;
        } catch (error) {
          if (
            error instanceof APIError &&
            error.body?.code === 'PASSKEY_NOT_FOUND'
          )
            return false;
          throw error;
        }
      }),
    ).catch(passkeySessionFailure);
  }

  const requestCode = (ctx: RequestContext, email: string) =>
    service.requestEmailCode(ctx, email);
  function verifyCode(ctx: RequestContext, email: string, code: string) {
    return service.verifyEmailCode(ctx, email, code, (signedIn, sessionId) =>
      checkedSession(signedIn.headers, sessionId, signedIn.response.user.id),
    );
  }

  function lookup(ctx: RequestContext, headers: Headers, readOnly = false) {
    return scoped(
      ctx,
      anonymous,
      () => readSession(headers, readOnly),
      readOnly,
    );
  }

  async function signOut(ctx: RequestContext, headers: Headers) {
    async function clear(input: Headers) {
      const result = await auth.api.signOut({
        headers: input,
        returnHeaders: true,
      });
      const cookie = sessionCookie(result.headers);
      if (!cookie) throw new Error('missing auth clearing cookie');
      return cookie;
    }

    if (ctx.actor.kind === 'anonymous') {
      // No signed token reaches Better Auth on this path.
      return clear(new Headers());
    }

    return scoped(ctx, ctx.actor, () => clear(headers));
  }

  return {
    cookieName,
    challengeName,
    startAuthentication,
    finishAuthentication,
    startRegistration,
    finishRegistration,
    listPasskeys,
    deletePasskey,
    requestCode,
    verifyCode,
    lookup,
    signOut,
    $context: auth.$context,
  };
}

export type Auth = ReturnType<typeof createAuth>;
