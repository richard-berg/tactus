CREATE TABLE "external_ref" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"external_type" text NOT NULL,
	"external_id" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	CONSTRAINT "external_ref_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "external_ref_external_id_check" CHECK (length("external_ref"."external_id") <= 512)
);
--> statement-breakpoint
ALTER TABLE "external_ref" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "import_decision" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "import_decision_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "import_decision_fingerprint_check" CHECK ("import_decision"."fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "import_decision" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "import_profile" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"preset" text NOT NULL,
	CONSTRAINT "import_profile_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "import_profile_preset_check" CHECK ("import_profile"."preset" in ('generic', 'cantori'))
);
--> statement-breakpoint
ALTER TABLE "import_profile" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "import_review_item" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"blocking" boolean NOT NULL,
	"status" text NOT NULL,
	"proposal" jsonb NOT NULL,
	"default_value" jsonb NOT NULL,
	"sort_key" text NOT NULL,
	CONSTRAINT "import_review_item_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "import_review_item_status_check" CHECK ("import_review_item"."status" in ('pending', 'decided', 'defaulted')),
	CONSTRAINT "import_review_item_fingerprint_check" CHECK ("import_review_item"."fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "import_review_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "import_run" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"started_by" uuid NOT NULL,
	"status" text NOT NULL,
	"mode" text NOT NULL,
	"auto_commit" boolean NOT NULL,
	"started_at" timestamptz NOT NULL,
	"finished_at" timestamptz,
	"progress" jsonb NOT NULL,
	"counts" jsonb NOT NULL,
	"error_code" text,
	CONSTRAINT "import_run_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "import_run_status_check" CHECK ("import_run"."status" in (
        'queued', 'fetching', 'mapping', 'awaiting_review',
        'committing', 'committed', 'failed', 'cancelled'
      )),
	CONSTRAINT "import_run_mode_check" CHECK ("import_run"."mode" in ('initial', 'replay')),
	CONSTRAINT "import_run_error_code_check" CHECK ("import_run"."error_code" in (
        'auth_failed', 'unreachable', 'blocked_address', 'rate_limited',
        'timeout', 'too_large', 'unexpected_response', 'credentials_missing',
        'connector_disabled', 'cancelled', 'commit_conflict', 'internal'
      )),
	CONSTRAINT "import_run_error_code_status_check" CHECK ("import_run"."error_code" is null or "import_run"."status" = 'failed')
);
--> statement-breakpoint
ALTER TABLE "import_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "import_source" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"connector" text NOT NULL,
	"label" text NOT NULL,
	"config" jsonb NOT NULL,
	"secret_ref" text,
	"connection_status" text NOT NULL,
	"connection_checked_at" timestamptz,
	"last_fetched_at" timestamptz,
	CONSTRAINT "import_source_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "import_source_connector_check" CHECK ("import_source"."connector" in ('choirgenius', 'monday')),
	CONSTRAINT "import_source_connection_status_check" CHECK ("import_source"."connection_status" in (
        'untested', 'ok', 'auth_failed', 'unreachable', 'error'
      ))
);
--> statement-breakpoint
ALTER TABLE "import_source" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "external_ref" ADD CONSTRAINT "external_ref_source_id_fkey" FOREIGN KEY ("org_id","source_id") REFERENCES "public"."import_source"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_decision" ADD CONSTRAINT "import_decision_profile_id_fkey" FOREIGN KEY ("org_id","profile_id") REFERENCES "public"."import_profile"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_review_item" ADD CONSTRAINT "import_review_item_run_id_fkey" FOREIGN KEY ("org_id","run_id") REFERENCES "public"."import_run"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_run" ADD CONSTRAINT "import_run_profile_id_fkey" FOREIGN KEY ("org_id","profile_id") REFERENCES "public"."import_profile"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_source" ADD CONSTRAINT "import_source_profile_id_fkey" FOREIGN KEY ("org_id","profile_id") REFERENCES "public"."import_profile"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "external_ref_key_idx" ON "external_ref" USING btree ("org_id","source_id","external_type","external_id");--> statement-breakpoint
CREATE INDEX "external_ref_entity_idx" ON "external_ref" USING btree ("org_id","entity_type","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "import_decision_key_idx" ON "import_decision" USING btree ("org_id","profile_id","kind","subject_key");--> statement-breakpoint
CREATE UNIQUE INDEX "import_profile_org_idx" ON "import_profile" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "import_review_item_key_idx" ON "import_review_item" USING btree ("org_id","run_id","kind","subject_key");--> statement-breakpoint
CREATE INDEX "import_review_item_sort_idx" ON "import_review_item" USING btree ("org_id","run_id","kind","status","sort_key");--> statement-breakpoint
CREATE UNIQUE INDEX "import_run_active_idx" ON "import_run" USING btree ("org_id") WHERE "import_run"."status" in (
          'queued', 'fetching', 'mapping', 'awaiting_review', 'committing'
        );--> statement-breakpoint
CREATE INDEX "import_run_started_idx" ON "import_run" USING btree ("org_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "import_source_connector_idx" ON "import_source" USING btree ("org_id","connector");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "external_ref" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "import_decision" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "import_profile" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "import_review_item" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "import_run" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "import_source" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());