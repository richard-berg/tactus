import { defineCron, type CronHandler } from '@tactus/commands';
import { encodeInstant } from '@tactus/db';
import type { Logger } from '@tactus/observability';
import type { Pool } from 'pg';

const BATCH_SIZE = 100;

export const deadJobsCronName = 'worker.dead_jobs';

/** Queue maintenance only. Keep the queue pool out of product handlers and commands. */
export function deadJobsCron(queue: Pool, log: Logger): CronHandler {
  return defineCron({
    name: deadJobsCronName,
    pattern: '15 3 * * *',
    backfillPeriodMs: 24 * 60 * 60 * 1000,
    async handler(_args, { clock }) {
      const cutoff = encodeInstant(clock.now().subtract({ hours: 30 * 24 }));
      let after = '0';
      for (;;) {
        const client = await queue.connect();
        let destroy = false;
        try {
          // complete_jobs takes IDs alone. A concurrent retry or replacement must
          // abort this batch instead of deleting a job that has since changed.
          await client.query('begin isolation level repeatable read');
          // Graphile 0.18 advances run_at on failure (with backoff) and on
          // stale lock recovery (which can leave last_error null). Key reuse
          // touches updated_at even for dead jobs. Manual failures can leave
          // run_at unchanged, so require both timestamps to age for those.
          const { rows } = await client.query<{
            task: string;
            jobId: string;
            expired: boolean;
          }>(
            `select task_identifier as task, id::text as "jobId",
                    case when last_error is null or last_error = 'job failed' then run_at
                         else greatest(updated_at, run_at)
                    end < $1::timestamptz as expired
             from graphile_worker.jobs
             where attempts >= max_attempts and locked_at is null and locked_by is null
               and id > $2::bigint
             order by id limit $3`,
            [cutoff, after, BATCH_SIZE],
          );
          const expired: string[] = [];
          for (const { task, jobId, expired: remove } of rows) {
            // The cron's child logger would also bind its own task, jobId and requestId.
            log.warn({ task, jobId }, 'job permanently failed');
            if (remove) expired.push(jobId);
            after = jobId;
          }
          if (expired.length) {
            await client.query(
              'select id from graphile_worker.complete_jobs($1::bigint[])',
              [expired],
            );
          }
          await client.query('commit');
          if (rows.length < BATCH_SIZE) return;
        } catch (error) {
          try {
            await client.query('rollback');
          } catch {
            destroy = true;
          }
          throw error;
        } finally {
          client.release(destroy);
        }
      }
    },
  });
}
