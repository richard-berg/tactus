import { FixedClock, timeContext } from '@tactus/clock';
import {
  addMailAllowlistEntryCommand,
  CommandForbidden,
  defineCommand,
  runCommand,
  type CommandContext,
  type CommandTx,
} from '@tactus/commands';
import { systemActor } from '@tactus/commands/system';
import { schema } from '@tactus/db';
import type { FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  PERSON_LINKED,
  seedOrgs,
  seedTaxonomy,
  SYNTHETIC_NOW,
  SYNTHETIC_REQUEST_ID,
} from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { z } from 'zod';
import {
  createOrgMailer,
  type MailProvider,
  type OrgMailContext,
  type OutboundMail,
} from '../index.ts';
import { createRecordingMailProvider } from '../testing.ts';
import { mail, testDeps } from './mail.ts';

export const operator = 'op@test.example';
export const member = 'member1@cantori.example';

export async function setupGate(freshDb: FreshDb) {
  const client = await freshDb.migrator();
  await seedOrgs(client, { live: [ORG_B] });
  await seedTaxonomy(client);
  const pool = freshDb.appPool();
  const admin: CommandContext = {
    ...timeContext(new FixedClock(SYNTHETIC_NOW), null),
    orgId: ORG_A,
    source: 'admin',
    actor: { kind: 'person', id: PERSON_LINKED },
    requestId: SYNTHETIC_REQUEST_ID,
  };
  const allow = (address = operator) =>
    runCommand(pool, admin, addMailAllowlistEntryCommand, { address });
  const provider = createRecordingMailProvider();
  const { deps, logs } = testDeps();
  const context: OrgMailContext = {
    orgId: ORG_A,
    origin: 'report',
    originId: null,
    idempotencyKey: null,
    replay: null,
  };
  const run = <T>(handler: (tx: CommandTx) => Promise<T>, orgId = ORG_A) =>
    runCommand(
      pool,
      {
        ...admin,
        orgId,
        source: 'system',
        actor: systemActor('job.synthetic_mail'),
      },
      defineCommand({
        type: 'synthetic.mail',
        scope: 'org',
        input: z.object({}),
        system: ['job.synthetic_mail'],
        // The lifecycle row lock assigns a transaction ID even on send-only probes.
        allowNoEvent: true,
        authorize: () => Promise.reject(new CommandForbidden()),
        handler,
      }),
      {},
    );
  const mailer = (transport: MailProvider = provider) =>
    createOrgMailer({ provider: transport, logger: deps.logger });
  const send = (
    overrides: Partial<OutboundMail> = {},
    opts: Partial<OrgMailContext> = {},
    transport?: MailProvider,
    tenant = opts.orgId ?? ORG_A,
  ) => {
    const ctx = { ...context, ...opts };
    return run(
      (tx) =>
        mailer(transport).send(
          tx,
          ctx,
          mail({
            origin: { kind: 'org', orgId: ctx.orgId },
            to: [{ address: member }],
            ...overrides,
          }),
        ),
      tenant,
    );
  };
  const captured = (orgId = ORG_A) =>
    asTenant(client, orgId, async () =>
      drizzle({ client })
        .select()
        .from(schema.capturedMail)
        .where(eq(schema.capturedMail.orgId, orgId)),
    );
  return {
    client,
    pool,
    admin,
    allow,
    provider,
    logs,
    context,
    run,
    mailer,
    send,
    captured,
  };
}
