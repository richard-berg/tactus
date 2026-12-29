ALTER TABLE "import_run" ADD COLUMN "wipe" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "import_run" ADD COLUMN "wiped_at" timestamptz;