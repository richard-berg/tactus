import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from '@hono/zod-openapi';
import { displayName } from '@tactus/domain';
import { MailSendError } from '@tactus/mail';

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
  const operations = new AsyncLocalStorage<Operation>();

  const service = createAuthAdapter(
    {
      ...deps,
      displayName,
      signInIdentifier: (email) => `sign-in-otp-${email}`,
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

  const requestCode = (ctx: RequestContext, email: string) =>
    service.requestEmailCode(ctx, email);
  function verifyCode(ctx: RequestContext, email: string, code: string) {
    return service.verifyEmailCode(
      ctx,
      email,
      code,
      async (signedIn, sessionId) => {
        // Validate the newly signed cookie in this same transaction before committing.
        const cookie = sessionCookie(signedIn.headers);
        const pair = cookie?.split(';', 1)[0];
        if (!cookie || !pair) throw new Error('missing auth session cookie');

        const { info } = await readSession(new Headers({ cookie: pair }));
        if (
          !info ||
          info.session.id !== sessionId ||
          info.person.id !== signedIn.response.user.id
        ) {
          throw new Error('inconsistent auth session');
        }

        return { info, cookie };
      },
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
    requestCode,
    verifyCode,
    lookup,
    signOut,
    $context: auth.$context,
  };
}

export type Auth = ReturnType<typeof createAuth>;
