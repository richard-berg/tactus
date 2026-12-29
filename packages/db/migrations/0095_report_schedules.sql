CREATE TABLE "report_run" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"schedule_id" uuid NOT NULL,
	"revision" uuid NOT NULL,
	"fires_at" timestamptz NOT NULL,
	"outcome" text NOT NULL,
	"recipient_count" integer NOT NULL,
	"excluded_count" integer DEFAULT 0 NOT NULL,
	"error_kind" text,
	"committed_at" timestamptz NOT NULL,
	CONSTRAINT "report_run_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "report_run_outcome_check" CHECK ("report_run"."outcome" in ('sent','nothing_to_send','failed')),
	CONSTRAINT "report_run_error_kind_check" CHECK ("report_run"."error_kind" in ('plan_error','invalid_parameters','unknown_kind')),
	CONSTRAINT "report_run_error_check" CHECK (("report_run"."outcome"='failed') = ("report_run"."error_kind" is not null)),
	CONSTRAINT "report_run_count_check" CHECK ("report_run"."recipient_count" >= 0 and "report_run"."excluded_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "report_run" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "report_schedule" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"cadence" jsonb NOT NULL,
	"recipients" jsonb NOT NULL,
	"reply_to_position_id" uuid,
	"parameters" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"revision" uuid NOT NULL,
	"updated_at" timestamptz NOT NULL,
	"skipped_through" timestamptz,
	CONSTRAINT "report_schedule_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "report_schedule_name_check" CHECK (char_length("report_schedule"."name") between 1 and 120),
	CONSTRAINT "report_schedule_recipients_check" CHECK (jsonb_array_length("report_schedule"."recipients") between 1 and 10)
);
--> statement-breakpoint
ALTER TABLE "report_schedule" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "report_run" ADD CONSTRAINT "report_run_schedule_id_fkey" FOREIGN KEY ("org_id","schedule_id") REFERENCES "public"."report_schedule"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedule" ADD CONSTRAINT "report_schedule_reply_to_position_id_fkey" FOREIGN KEY ("org_id","reply_to_position_id") REFERENCES "public"."position"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "report_run_uq" ON "report_run" USING btree ("org_id","schedule_id","fires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "report_schedule_name_uq" ON "report_schedule" USING btree ("org_id","name");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "report_run" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "report_schedule" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());