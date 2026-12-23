-- The queue's role (#156, ADR-005, ADR-021). See "Roles" in packages/db/README.md.
-- bootstrapRoles() creates tactus_worker before migrate() runs. It works graphile-worker's queue
-- and nothing else: no privileges in public, and no CREATE anywhere. Domain writes go through
-- tactus_app, under RLS and the audit trail.
GRANT USAGE ON SCHEMA graphile_worker TO tactus_worker;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA graphile_worker TO tactus_worker;
--> statement-breakpoint
-- The runtime only reads the schema version. Only migrate(), as the migrator, changes it.
REVOKE INSERT, UPDATE, DELETE ON graphile_worker.migrations FROM tactus_worker;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA graphile_worker TO tactus_worker;
--> statement-breakpoint
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA graphile_worker TO tactus_worker;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE tactus_migrator IN SCHEMA graphile_worker
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tactus_worker;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE tactus_migrator IN SCHEMA graphile_worker
  GRANT USAGE, SELECT ON SEQUENCES TO tactus_worker;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE tactus_migrator IN SCHEMA graphile_worker
  GRANT EXECUTE ON FUNCTIONS TO tactus_worker;
--> statement-breakpoint
-- graphile-worker turns row level security on for its tables and writes no policy, which hides
-- every row from all but their owner. checkCommandLayer() reports a table an upgrade leaves without.
CREATE POLICY tactus_worker ON graphile_worker._private_jobs
  TO tactus_worker USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY tactus_worker ON graphile_worker._private_job_queues
  TO tactus_worker USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY tactus_worker ON graphile_worker._private_tasks
  TO tactus_worker USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY tactus_worker ON graphile_worker._private_known_crontabs
  TO tactus_worker USING (true) WITH CHECK (true);
