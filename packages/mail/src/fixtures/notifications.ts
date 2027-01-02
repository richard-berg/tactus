// End-to-end notification fixture. Reuse #60's real tenant gate and synthetic orgs.
import { timeContext } from '@tactus/clock';
import {
  taskHandlers,
  withReadTransaction,
  type JobEnvelope,
} from '@tactus/commands';
import { createJobRunner } from '@tactus/commands/jobs';
import { getOrg, schema, sensitiveColumns, uuidv7 } from '@tactus/db';
import {
  deliverEmailTask,
  type NotificationCategory,
  type TemplateKind,
} from '@tactus/domain';
import {
  buildOutboundMail,
  CATALOGS,
  commitPlannedEmails,
  compileTemplate,
  loadMergeData,
  renderForRecipient,
  senderIdentity,
  type MergeField,
  type PlannedEmail,
  type NotificationMailLookup,
} from '@tactus/notify';
import { createLogger, redactionPolicy } from '@tactus/observability';
import { canary, captureLogs } from '@tactus/observability/testing';
import type { FreshDb } from '@tactus/test-db';
import {
  asTenant,
  ORG_A,
  ORG_B,
  ORG_A_EVENTS,
  ORG_B_EVENTS,
  ORG_A_PEOPLE,
  ORG_B_PEOPLE,
  ORG_A_PRODUCTIONS,
  ORG_B_PRODUCTIONS,
} from '@tactus/test-db/fixtures';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { notificationSender, type OrgMailer } from '../index.ts';
import { setupGate } from './evaluation.ts';

function allFields(fields: readonly MergeField[], prefix = ''): string {
  return fields
    .map(({ path, item }) =>
      item
        ? '{% for entry in ' +
          path +
          ' %}' +
          allFields(item, 'entry.') +
          '{% endfor %}'
        : '{{ ' + prefix + path + ' }}',
    )
    .join(' ');
}

interface DeliveryJob {
  id: string;
  task_identifier: string;
  key: string;
  max_attempts: number;
  payload: JobEnvelope<{ deliveryId: string }>;
}

export async function setupNotifications(freshDb: FreshDb, orgId = ORG_A) {
  const gate = await setupGate(freshDb);
  const { admin, client, pool } = gate;
  const { clock } = admin;
  const cfg = {
    mailDomain: 'mail.example.org',
    appOrigin: 'https://app.example.org',
  };
  const ctx = {
    ...admin,
    ...timeContext(clock, null),
    orgId,
    appOrigin: cfg.appOrigin,
  };
  const capture = captureLogs();
  const log = createLogger({
    clock,
    policy: redactionPolicy(sensitiveColumns(schema)),
    destination: capture.destination,
  });
  const people = orgId === ORG_B ? ORG_B_PEOPLE : ORG_A_PEOPLE;
  const eventId = (orgId === ORG_B ? ORG_B_EVENTS : ORG_A_EVENTS).winter
    .rehearsal1;
  const productionId = (orgId === ORG_B ? ORG_B_PRODUCTIONS : ORG_A_PRODUCTIONS)
    .winter;
  const run = {
    origin: 'reminder',
    originId: uuidv7(clock),
    runId: uuidv7(clock),
  } as const;

  const plan = (
    index = 0,
    category: NotificationCategory = 'account_security',
    kind: TemplateKind = 'event_relative',
  ) =>
    withReadTransaction(pool, ctx, async (tx): Promise<PlannedEmail> => {
      const person = people[index];
      if (!person) throw new Error('Missing fixture recipient');
      const subjectRef =
        kind === 'event_relative'
          ? ({ type: 'event', id: eventId } as const)
          : kind === 'production_start_relative'
            ? ({ type: 'production', id: productionId } as const)
            : null;
      const catalog = CATALOGS[kind];
      const template = compileTemplate(
        {
          subject: 'Hello {{ recipient.first_name }}',
          body: allFields(catalog.fields),
        },
        catalog,
      );
      if ('issues' in template) throw new Error('Invalid fixture template');
      const data = await loadMergeData(tx, ctx, {
        kind,
        orgPersonIds: [person.id],
        ...(subjectRef
          ? { subject: subjectRef }
          : { contextProduction: productionId }),
      });
      const sender = await senderIdentity(tx, ctx, cfg, {
        replyToPositionId: null,
      });
      const rendered = await renderForRecipient(
        template,
        data.get(person.id),
        await getOrg(tx),
      );
      return {
        origin: run.origin,
        originId: run.originId,
        orgPersonId: person.id,
        category,
        urgency: 'normal',
        subjectRef,
        inbox: {
          title: rendered.subject,
          summary: Array.from(rendered.text).slice(0, 500).join(''),
        },
        mail: buildOutboundMail({
          orgId,
          category,
          sender,
          to: { address: `Member${String(index)}@Example.org` },
          rendered,
        }),
      };
    });

  const commit = (
    planned: PlannedEmail[],
    rollback = false,
    runId = run.runId,
    lookup?: NotificationMailLookup,
  ) =>
    gate.run(async (tx) => {
      const result = await commitPlannedEmails(
        tx,
        ctx,
        { ...run, runId },
        planned,
        lookup,
      );
      if (rollback) throw new Error('Synthetic rollback');
      return result;
    }, orgId);
  const jobs = async () =>
    (
      await client.query<DeliveryJob>(
        "select j.id, j.task_identifier, j.key, j.max_attempts, p.payload from graphile_worker.jobs j join graphile_worker._private_jobs p using (id) where j.task_identifier=$1 and p.payload->>'orgId'=$2 order by j.id",
        [deliverEmailTask.name, orgId],
      )
    ).rows;
  const read = () =>
    withReadTransaction(pool, ctx, async (tx) => ({
      notifications: await tx
        .select()
        .from(schema.notification)
        .orderBy(schema.notification.recipientOrgPersonId),
      deliveries: await tx
        .select()
        .from(schema.notificationDelivery)
        .orderBy(schema.notificationDelivery.toAddress),
      events: await tx
        .select({
          type: schema.domainEvent.type,
          payload: schema.domainEvent.payload,
        })
        .from(schema.domainEvent),
    }));

  // Drive the registered Graphile wrapper with the actual enqueued envelope.
  // Only the scheduler's attempt metadata is synthetic, so tests need no sleeps.
  async function attempt(
    job: DeliveryJob,
    number = 1,
    mailer: OrgMailer = gate.mailer(),
  ) {
    const runner = createJobRunner({
      clock,
      log,
      pool,
      taskHandlers,
      cronHandlers: [],
      sendNotification: notificationSender(mailer),
    });
    const task = runner.options.taskList[job.task_identifier];
    if (!task) throw new Error('Missing delivery task');
    const helpers = {
      job: { id: job.id, attempts: number, max_attempts: job.max_attempts },
    } as Parameters<typeof task>[1];
    await task(job.payload, helpers);
  }
  async function enqueue(category: NotificationCategory = 'account_security') {
    const item = await plan(0, category);
    const { deliveryIds } = await commit([item], false, uuidv7(clock));
    const job = (await jobs()).find(
      (j) => j.payload.payload.deliveryId === deliveryIds[0],
    );
    if (!job) throw new Error('Missing job');
    return { job, item };
  }
  return {
    ...gate,
    ctx,
    plan,
    commit,
    jobs,
    attempt,
    enqueue,
    read,
    runInfo: run,
    workerLogs: capture,
  };
}

export async function plantReminderCanaries(
  client: Awaited<ReturnType<FreshDb['migrator']>>,
) {
  const planted = {
    audition: canary('audition'),
    attendance: canary('attendance'),
    rsvp: canary('rsvp'),
    leave: canary('leave'),
    person: canary('person'),
    event: canary('event'),
    production: canary('production'),
  };
  await asTenant(client, ORG_A, async () => {
    const db = drizzle({ client });
    const { audition, attendance, rsvp, leave, orgPerson, event, production } =
      schema;
    await db
      .update(audition)
      .set({ auditionNotes: planted.audition })
      .where(eq(audition.orgId, ORG_A));
    await db
      .update(attendance)
      .set({ attendanceNote: planted.attendance })
      .where(eq(attendance.orgId, ORG_A));
    await db
      .update(rsvp)
      .set({ note: planted.rsvp })
      .where(eq(rsvp.orgId, ORG_A));
    await db
      .update(leave)
      .set({ leaveReason: planted.leave })
      .where(eq(leave.orgId, ORG_A));
    for (const [table, note] of [
      [orgPerson, planted.person],
      [event, planted.event],
      [production, planted.production],
    ] as const) {
      await db
        .update(table)
        .set({ custom: { note } })
        .where(eq(table.orgId, ORG_A));
    }
  });
  return Object.values(planted);
}
