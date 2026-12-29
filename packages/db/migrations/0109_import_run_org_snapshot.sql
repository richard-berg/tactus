ALTER TABLE "import_run" ADD COLUMN "org_name" text;--> statement-breakpoint
ALTER TABLE "import_run" ADD COLUMN "time_zone" text;--> statement-breakpoint
ALTER TABLE "import_run" ADD CONSTRAINT "import_run_org_snapshot_check" CHECK (("import_run"."org_name" is null) = ("import_run"."time_zone" is null));