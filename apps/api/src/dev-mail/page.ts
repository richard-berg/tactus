import type { OpenAPIHono } from '@hono/zod-openapi';
import { withReadTransaction } from '@tactus/commands';
import { activeAt, decodeInstant, schema } from '@tactus/db';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppEnv, RequestContext } from '../context.ts';
import { databaseIsSyntheticOnly } from './guard.ts';
import { newestFirst } from './provider.ts';
import {
  PreviewRefused,
  SyntheticAddress,
  withPreviewMail,
  type Preview,
} from './storage.ts';

const Message = z.object({
  received_at: z.string(),
  to_addresses: z.array(SyntheticAddress).min(1),
  subject: z.string(),
  text_body: z.string(),
});

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function signInHints(
  deps: Preview,
  ctx: RequestContext,
): Promise<string[]> {
  const { org, orgPerson, person, roleAssignment: role } = schema;
  const orgs = await withPreviewMail(deps, 'read', (db) =>
    db.select({ id: org.id, slug: org.slug }).from(org).orderBy(org.slug),
  );
  const hints: string[] = [];
  for (const { id: orgId, slug } of orgs) {
    const admins = await withReadTransaction(
      deps.pool,
      { ...ctx, orgId, actor: { kind: 'anonymous' } },
      async (db) => {
        // Every tenant read checks the same snapshot as its hint query.
        if (!(await databaseIsSyntheticOnly(db))) throw new PreviewRefused();
        return db
          .select({ email: person.loginEmail })
          .from(role)
          .innerJoin(
            orgPerson,
            and(eq(orgPerson.orgId, orgId), eq(orgPerson.id, role.orgPersonId)),
          )
          .innerJoin(person, eq(person.id, orgPerson.personId))
          .where(
            and(
              eq(role.orgId, orgId),
              eq(role.role, 'org_admin'),
              isNull(role.scopeGroupId),
              isNull(role.productionId),
              sql`upper_inf(${role.validDuring})`,
              activeAt(role.validDuring, ctx.wallClock.now()),
              isNotNull(person.loginEmail),
            ),
          )
          .orderBy(person.loginEmail)
          .limit(10);
      },
    );
    const emails = admins.map(({ email }) =>
      escapeHtml(SyntheticAddress.parse(email)),
    );
    if (emails.length)
      hints.push(
        `<li><strong>${escapeHtml(slug)}</strong> ${emails.join(', ')}</li>`,
      );
  }
  return hints;
}

async function page(deps: Preview, ctx: RequestContext): Promise<string> {
  const hints = await signInHints(deps, ctx);
  // Recheck after all the separate tenant snapshots, before releasing any data.
  return withPreviewMail(deps, 'read', async (db) => {
    const { rows } = await db.execute(sql`
      select received_at::text, to_addresses, subject, text_body
      from tactus_dev.dev_mail_message
      where origin = 'platform'
      order by ${newestFirst} limit 50`);
    const messages = rows.map((row) => {
      const message = Message.parse(row);
      const instant = decodeInstant(message.received_at).toString();
      return `<article>
        <h3>${escapeHtml(message.subject)}</h3>
        <p><time>${escapeHtml(instant)}</time> · To ${escapeHtml(message.to_addresses.join(', '))}</p>
        <pre>${escapeHtml(message.text_body)}</pre>
      </article>`;
    });
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Preview mail · Tactus</title>
</head>
<body>
  <main>
    <h1>Preview mail</h1>
    <p><strong>Preview only: synthetic data. Mail sent by this preview appears here instead of being delivered.</strong></p>
    <h2>Admin sign-in addresses</h2>
    ${hints.length ? `<ul>${hints.join('')}</ul>` : '<p>No admin logins are provisioned.</p>'}
    <h2>Latest messages</h2>
    ${messages.join('') || '<p>No messages yet.</p>'}
  </main>
</body>
</html>`;
  });
}

export function registerDevMail(app: OpenAPIHono<AppEnv>, deps: Preview): void {
  if (deps.config.env !== 'preview' || deps.config.mail.provider !== 'dev')
    return;
  app.get('/dev/mail', async (c) => {
    try {
      return c.body(await page(deps, c.var.ctx), 200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'X-Robots-Tag': 'noindex',
      });
    } catch {
      // Never report a driver or validation error containing a message.
      c.var.ctx.log.error('Preview mail read refused');
      return c.notFound();
    }
  });
}
