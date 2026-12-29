CREATE TABLE "reminder_rule" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"trigger_kind" text NOT NULL,
	"trigger" jsonb NOT NULL,
	"audience" jsonb NOT NULL,
	"template_id" uuid NOT NULL,
	"category" text NOT NULL,
	"urgency" text NOT NULL,
	"reply_to_position_id" uuid,
	"cap_count" integer NOT NULL,
	"cap_days" integer NOT NULL,
	"active" boolean NOT NULL,
	"revision" uuid NOT NULL,
	"updated_at" timestamptz NOT NULL,
	"skipped_through" timestamptz,
	CONSTRAINT "reminder_rule_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "reminder_rule_name_check" CHECK (char_length("reminder_rule"."name") between 1 and 120),
	CONSTRAINT "reminder_rule_trigger_kind_check" CHECK ("reminder_rule"."trigger_kind" in ('event_relative','production_start_relative','recurring')),
	CONSTRAINT "reminder_rule_trigger_check" CHECK ("reminder_rule"."trigger_kind" is not distinct from ("reminder_rule"."trigger"->>'kind')),
	CONSTRAINT "reminder_rule_category_check" CHECK ("reminder_rule"."category" in ('schedule_changes','reminders','mentions_comments','bulletins','tasks','admin_reports')),
	CONSTRAINT "reminder_rule_urgency_check" CHECK ("reminder_rule"."urgency" in ('normal','low')),
	CONSTRAINT "reminder_rule_cap_check" CHECK ("reminder_rule"."cap_count" between 1 and 10 and "reminder_rule"."cap_days" between 1 and 365)
);
--> statement-breakpoint
ALTER TABLE "reminder_rule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "reminder_run" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"occurrence_key" text NOT NULL,
	"fires_at" timestamptz NOT NULL,
	"subject_type" text,
	"subject_id" uuid,
	"outcome" text NOT NULL,
	"recipient_count" integer NOT NULL,
	"suppressed_leave" integer NOT NULL,
	"suppressed_cap" integer NOT NULL,
	"no_address" integer NOT NULL,
	"error_kind" text,
	"committed_at" timestamptz NOT NULL,
	CONSTRAINT "reminder_run_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "reminder_run_subject_type_check" CHECK ("reminder_run"."subject_type" in ('event','production')),
	CONSTRAINT "reminder_run_subject_check" CHECK (("reminder_run"."subject_type" is null) = ("reminder_run"."subject_id" is null)),
	CONSTRAINT "reminder_run_outcome_check" CHECK ("reminder_run"."outcome" in ('sent','nothing_to_send','failed')),
	CONSTRAINT "reminder_run_error_check" CHECK (("reminder_run"."outcome" = 'failed') = ("reminder_run"."error_kind" is not null) and "reminder_run"."error_kind" = 'plan_error' or ("reminder_run"."outcome" <> 'failed' and "reminder_run"."error_kind" is null)),
	CONSTRAINT "reminder_run_counts_check" CHECK ("reminder_run"."recipient_count" >= 0 and "reminder_run"."no_address" between 0 and "reminder_run"."recipient_count" and "reminder_run"."suppressed_leave" >= 0 and "reminder_run"."suppressed_cap" >= 0)
);
--> statement-breakpoint
ALTER TABLE "reminder_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "reminder_rule" ADD CONSTRAINT "reminder_rule_template_id_fkey" FOREIGN KEY ("org_id","template_id") REFERENCES "public"."message_template"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_rule" ADD CONSTRAINT "reminder_rule_reply_to_position_id_fkey" FOREIGN KEY ("org_id","reply_to_position_id") REFERENCES "public"."position"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_run" ADD CONSTRAINT "reminder_run_rule_id_fkey" FOREIGN KEY ("org_id","rule_id") REFERENCES "public"."reminder_rule"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_rule_name_uq" ON "reminder_rule" USING btree ("org_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_run_uq" ON "reminder_run" USING btree ("org_id","rule_id","occurrence_key");--> statement-breakpoint
CREATE INDEX "reminder_run_time_idx" ON "reminder_run" USING btree ("org_id","rule_id","fires_at","id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "reminder_rule" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "reminder_run" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());