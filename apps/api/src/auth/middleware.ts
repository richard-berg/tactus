import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv } from '../context.ts';
import { AS_OF_HEADER } from '../openapi.ts';
import { problem } from '../problems.ts';
import type { Auth } from './auth.ts';

/** Forward only the configured session cookie, preserving its signature. */
export function sessionHeaders(c: Context<AppEnv>, auth: Auth): Headers {
  const pair = c.req
    .header('cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${auth.cookieName}=`));

  return pair ? new Headers({ cookie: pair }) : new Headers();
}

export function sessionMiddleware(auth: Auth): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const headers = sessionHeaders(c, auth);
    if (!headers.has('cookie')) return next();

    const { info, cookie } = await auth.lookup(
      c.var.ctx,
      headers,
      c.req.header(AS_OF_HEADER) !== undefined,
    );

    if (info) {
      c.set('sessionInfo', info);
      c.set('ctx', {
        ...c.var.ctx,
        actor: {
          kind: 'person',
          personId: info.person.id,
          sessionId: info.session.id,
        },
      });
    }

    await next();

    // A successful verification or sign-out supersedes a lookup refresh.
    if (
      cookie &&
      !c.res.headers
        .getSetCookie()
        .some((value) => value.startsWith(`${auth.cookieName}=`))
    ) {
      c.res.headers.append('Set-Cookie', cookie);
    }
  };
}

export function requirePerson(c: Context<AppEnv>) {
  if (c.var.ctx.actor.kind === 'anonymous') {
    return problem(c, 'unauthenticated');
  }
  return undefined;
}
