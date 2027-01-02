import type { Client } from 'pg';

// CLI tests pass the canary in a connection setting. The local adapter rejects
// URL options, so those tests bind the canary as a synthetic queue key instead.
export async function failQueueWrite(
  migrator: Client,
  write: 'claim' | 'result' | 'cron',
) {
  await migrator.query(`
    create function graphile_worker.synthetic_failure() returns trigger language plpgsql as $fn$
    begin
      perform pg_advisory_xact_lock(189);
      raise exception 'queue write failed %', coalesce(
        current_setting('synthetic.failure', true), to_jsonb(old)->>'key'
      );
    end
    $fn$;
  `);
  const triggers = {
    claim: `create trigger synthetic_failure before update of attempts on graphile_worker._private_jobs
            for each row execute function graphile_worker.synthetic_failure()`,
    result: `create trigger synthetic_failure before delete or update of last_error on graphile_worker._private_jobs
             for each row execute function graphile_worker.synthetic_failure()`,
    cron: `create trigger synthetic_failure before insert on graphile_worker._private_known_crontabs
           for each row execute function graphile_worker.synthetic_failure()`,
  };
  await migrator.query(triggers[write]);
}
