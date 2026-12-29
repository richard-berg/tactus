// Explicit post-seed job. Never imported by the regular seeder, API, or worker.
import { SystemClock, timeContext, type Clock } from '@tactus/clock';
import {
  CommandForbidden,
  defineCommand,
  runCommand,
  type CommandTx,
  type HandlerContext,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { checkRolePosture, schema, uuidv7 } from '@tactus/db';
import {
  previewAdminScope,
  previewHasNoOperators,
  previewMailTableIsReady,
} from '@tactus/db/preview';
import { ProfileFields } from '@tactus/domain';
import {
  createLogger,
  redactionPolicy,
  type Logger,
} from '@tactus/observability';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import { z } from 'zod';
import { checkDatabase, SeedRefused } from './guard.ts';

const Preview = z.object({
  TACTUS_ENV: z.literal('preview'),
  TACTUS_MAIL_PROVIDER: z.literal('dev'),
});
const appUrl = z
  .string()
  .regex(
    /^postgres(?:ql)?:\/\/tactus_app:[^@/?#\s\\]+@[^@/?#\s\\]+\/[a-zA-Z0-9_-]+(?:\?sslmode=(?:require|verify-ca|verify-full))?$/,
  )
  .transform((value, ctx) => {
    const url = URL.parse(value);
    if (!url?.hostname || url.port === '0' || /:\/[^/]/.test(value)) {
      ctx.addIssue({ code: 'custom', message: 'Invalid database URL' });
      return z.NEVER;
    }
    if (!url.port) url.port = '5432';
    return url.href;
  });

const Admins = z
  .array(
    z.object({
      id: z.uuidv7(),
      login: z.string().nullable(),
      original: z.boolean(),
      seeded: z.literal(true),
    }),
  )
  .min(1);

async function admins(tx: CommandTx, ctx: HandlerContext, orgId: string) {
  // Only accept a link and active grant from the org's original seed transaction.
  // The trigger's append-only tenant audit binds the events to the actual writer.
  // Matching each physical writer to the audited transaction rejects later replacements.
  const { rows } = await tx.execute(sql`
    with seed as (
      select e.type, e.payload, e.xmin as writer
      from public.domain_event e
      join public.audit_log a on a.org_id = e.org_id and a.row_id = e.id
       and a.table_name = 'domain_event' and a.op = 'insert'
       and a.db_role = 'tactus_app' and a.xact_id = e.xact_id and a.xmin = e.xmin
       and a.request_id = e.request_id and a.actor_kind = e.actor_kind and a.actor_purpose = e.actor_purpose
      where e.org_id = ${orgId} and e.command = 'synthetic.seed_org'
        and e.xmin = e.xact_id::text::xid8::xid
        and e.actor_kind = 'system' and e.actor_purpose = 'seed.synthetic' and e.source = 'system'
        and e.type in ('org.created', 'org_person.linked', 'role_assignment.granted')
    )
    select p.id, p.login_email as login, p.xmin = o.xmin as original,
      o.xmin = op.xmin and o.xmin = role_assignment.xmin and not p.email_verified
      and (select count(*) = 1 and bool_and(linked_org_id = o.id and org_person_id = op.id)
           from public.person_org_link where person_id = p.id)
      and exists (select 1 from seed where writer = o.xmin and type = 'org.created'
                  and payload->>'orgId' = o.id::text)
      and exists (select 1 from seed where writer = o.xmin and type = 'org_person.linked'
                  and payload->>'orgPersonId' = op.id::text and payload->>'personId' = p.id::text)
      and exists (select 1 from seed where writer = o.xmin and type = 'role_assignment.granted'
                  and payload->>'orgPersonId' = op.id::text and payload->>'role' = 'org_admin'
                  and payload->>'roleAssignmentId' = role_assignment.id::text) as seeded
    from public.role_assignment
    join public.org o on o.id = role_assignment.org_id
    join public.org_person op on op.org_id = ${orgId} and op.id = role_assignment.org_person_id
    left join public.person p on p.id = op.person_id
    where ${previewAdminScope(orgId, ctx.now)}`);
  const parsed = Admins.safeParse(rows);
  if (!parsed.success) throw new SeedRefused();
  return parsed.data;
}

const purpose = 'seed.preview_admins';
// Like synthetic.seed_org, this command is private to a standalone synthetic
// tool. The only write is global and audited, just like person.create.
const provision = defineCommand({
  type: 'synthetic.provision_preview_admins',
  scope: 'platform',
  input: Preview,
  system: [purpose],
  authorize: () => Promise.reject(new CommandForbidden()),
  async handler(tx, ctx) {
    await tx.execute(sql`set local search_path = pg_catalog, public`);
    await tx.execute(sql`lock table public.org in share mode`);
    await checkDatabase(tx);
    if (!(await previewMailTableIsReady(tx))) throw new SeedRefused();
    await tx.execute(
      sql`lock table tactus_dev.dev_mail_message in access share mode`,
    );
    // Run before any sign-in. Serialize concurrent attempts and keep identity
    // links, assignments and auth state stable through the final write.
    await tx.execute(sql`lock table public.person in exclusive mode`);
    await tx.execute(sql`lock table public.org_person, public.role_assignment,
      public.auth_session, public.auth_account, public.auth_passkey, public.auth_verification in share mode`);
    if (!(await previewHasNoOperators(tx))) throw new SeedRefused();
    const { rows } = await tx.execute(sql`
      select not exists (select 1 from public.auth_account)
         and not exists (select 1 from public.auth_session)
         and not exists (select 1 from public.auth_passkey)
         and not exists (select 1 from public.auth_verification)
         and not exists (select 1 from pg_catalog.pg_class
           where relnamespace = 'public'::regnamespace and relname in
           ('person','person_org_link','auth_account','auth_session','auth_passkey','auth_verification')
           and pg_catalog.row_security_active(oid)) as safe,
         (select count(login_email)::int from public.person) as logins`);
    const state = rows[0];
    if (state?.['safe'] !== true) throw new SeedRefused();
    const orgs = await tx.select({ id: schema.org.id }).from(schema.org);
    if (!orgs.length) throw new SeedRefused();
    const targets = [];
    let existing = 0;
    for (const { id: orgId } of orgs) {
      const eligible = await tx.forOrg(orgId, (tenant) =>
        admins(tenant, ctx, orgId),
      );
      for (const { id, login, original } of eligible) {
        // Never copy a contact address or accept caller-supplied identity data.
        const loginEmail = ProfileFields.shape.email
          .unwrap()
          .parse(`preview-admin-${id}@example.test`);
        if (login === loginEmail) existing++;
        else if (login === null && original) targets.push({ id, loginEmail });
        else throw new SeedRefused();
      }
    }
    // Matching logins need no writes. They cannot establish that profiles
    // have stayed unchanged since provisioning. Never adopt a partial setup.
    if (state['logins'] !== existing || (existing && targets.length))
      throw new SeedRefused();
    for (const { id, loginEmail } of targets) {
      const { person } = schema;
      const [conflict] = await tx
        .select({ id: person.id })
        .from(person)
        .where(sql`lower(btrim(${person.email})) = ${loginEmail}`)
        .limit(1);
      if (conflict) throw new SeedRefused();
      const updated = await tx
        .update(person)
        .set({ loginEmail })
        .where(
          and(
            eq(person.id, id),
            isNull(person.loginEmail),
            eq(person.emailVerified, false),
          ),
        )
        .returning({ id: person.id });
      if (updated.length !== 1) throw new SeedRefused();
    }
    if (!(await previewMailTableIsReady(tx))) throw new SeedRefused();
    return targets.length;
  },
});

export async function runPreviewLogins(
  env: Readonly<Record<string, string | undefined>>,
  clock: Clock,
  logger: Logger,
): Promise<0 | 1 | 2> {
  try {
    const mode = Preview.safeParse(env);
    const url = appUrl.safeParse(env['DATABASE_URL']);
    if (!mode.success || !url.success) throw new SeedRefused();
    const pool = new Pool({
      connectionString: url.data,
      max: 1,
      connectionTimeoutMillis: 10000,
    });
    pool.on('error', () => {
      logger.error('Preview login connection failed');
    });
    try {
      const client = await pool.connect();
      try {
        if ((await checkRolePosture(client, 'app')).length)
          throw new SeedRefused();
      } finally {
        client.release();
      }
      const provisioned = await runCommand(
        pool,
        {
          ...timeContext(clock, null),
          actor: systemActor(purpose),
          orgId: null,
          requestId: uuidv7(clock),
          source: 'system',
        },
        provision,
        mode.data,
      );
      logger.info({ provisioned }, 'Preview administrator logins ready');
      return 0;
    } finally {
      await pool.end();
    }
  } catch (error) {
    if (error instanceof SeedRefused) {
      logger.error('Preview administrator provisioning refused');
      return 2;
    }
    logger.error('Preview administrator provisioning failed');
    return 1;
  }
}

if (import.meta.main) {
  const clock = new SystemClock();
  process.exitCode = await runPreviewLogins(
    process.env,
    clock,
    createLogger({ clock, policy: redactionPolicy([]) }),
  );
}
