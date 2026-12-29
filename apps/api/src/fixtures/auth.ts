import { timeContext } from '@tactus/clock';
import { authStore, uuidv7 } from '@tactus/db';
import { createRecordingMailProvider, decodeMime } from '@tactus/mail/testing';
import type { Client } from 'pg';
import { createAuth } from '../auth/auth.ts';
import type { createApp } from '../app.ts';
import { authClient, withAuthScope } from '../auth/scope.ts';
import type { AppDeps } from '../context.ts';

type App = ReturnType<typeof createApp>;
const fixtures = new WeakMap<App, AppDeps>();

export function registerAuthFixture(app: App, deps: AppDeps): void {
  fixtures.set(app, deps);
}

/** Exclude only pre-existing history, including the audited person fixtures. */
export async function captureAuthAudit(db: Client) {
  const before = await db.query<{ id: string }>(
    'select id from global_audit_log',
  );
  return async () => {
    const result = await db.query<{ table_name: string; op: string }>(
      'select * from global_audit_log where id <> all($1::uuid[])',
      [before.rows.map((row) => row.id)],
    );
    return result.rows;
  };
}

/** Issue a signed test session without giving the production adapter a bypass. */
export async function sessionCookieFor(
  app: App,
  personId: string,
): Promise<string> {
  const deps = fixtures.get(app);
  if (!deps) throw new Error('Expected an app from setupWithDb');
  const { clock } = deps;
  const ctx = {
    ...timeContext(clock, null),
    requestId: uuidv7(clock),
    actor: { kind: 'anonymous' as const },
    log: deps.logger,
  };
  const person = await withAuthScope(deps, ctx, ctx.actor, () =>
    authStore(authClient().rows).personById(personId),
  );
  if (!person?.loginEmail)
    throw new Error('Fixture requires a provisioned login');
  // Exercise the same scoped internal adapter and cookie signing as the
  // real flow. Never deliver mail, even if the app has another provider.
  const mail = createRecordingMailProvider();
  const auth = createAuth({ ...deps, mail });
  await auth.requestCode(
    { ...ctx, requestId: uuidv7(clock) },
    person.loginEmail,
  );
  const message = mail.sent[0];
  if (!message) throw new Error('Missing fixture message');
  const code = (await decodeMime(message.raw)).text.match(/\b\d{6}\b/)?.[0];
  if (!code) throw new Error('Missing fixture code');
  const signed = await auth.verifyCode(
    { ...ctx, requestId: uuidv7(clock) },
    person.loginEmail,
    code,
  );
  const pair = signed?.cookie.split(';', 1)[0];
  if (!pair || signed.info.person.id !== personId)
    throw new Error('Unexpected fixture session');
  return pair;
}
