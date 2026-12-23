// Refreshing materialized membership (#40): the two commands, and the job and hourly cron that run
// them. Only those jobs may run them.
import { refreshOrgAudiences } from '@tactus/audience';
import { schema } from '@tactus/db';
import { asc } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand, type CommandTx } from '../define.ts';
import { CommandForbidden } from '../errors.ts';
import { defineCron, defineTaskHandler } from '../jobs/define.ts';
import { refreshOrgJobOptions, refreshOrgTask } from './task.ts';

const forbidden = () => Promise.reject(new CommandForbidden());

/** Refreshes every expression group in the org. An unchanged refresh writes nothing. */
export const refreshOrgAudiencesCommand = defineCommand({
  type: 'audience.refresh_org',
  scope: 'org',
  input: z.object({}),
  allowNoEvent: true,
  system: ['job.audience.refresh_org'],
  authorize: forbidden,
  handler: (tx, ctx) => refreshOrgAudiences(tx, ctx),
});

/** Enqueues `audience.refresh_org` for every org, each in its own tenant. */
export const refreshAllAudiencesCommand = defineCommand({
  type: 'audience.refresh_all',
  scope: 'platform',
  input: z.object({}),
  system: ['job.audience.refresh_all'],
  authorize: forbidden,
  async handler(tx: CommandTx) {
    const orgs = await tx
      .select({ id: schema.org.id })
      .from(schema.org)
      .orderBy(asc(schema.org.id));
    for (const { id } of orgs) {
      await tx.forOrg(id, (org) =>
        org.enqueue(refreshOrgTask, { orgId: id }, refreshOrgJobOptions(id)),
      );
    }
  },
});

export const refreshOrgHandler = defineTaskHandler(
  refreshOrgTask,
  async ({ orgId }, job) => {
    await job.run(refreshOrgAudiencesCommand, {}, { orgId, source: 'system' });
  },
);

/** Hourly, so changes that only time makes (a range ending) appear. */
export const refreshAllCron = defineCron({
  name: 'audience.refresh_all',
  pattern: '7 * * * *',
  handler: async (_args, job) => {
    await job.run(refreshAllAudiencesCommand, {});
  },
});
