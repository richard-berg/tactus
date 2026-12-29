CREATE TABLE "notification" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"recipient_org_person_id" uuid NOT NULL,
	"category" text NOT NULL,
	"urgency" text NOT NULL,
	"origin" text NOT NULL,
	"origin_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"subject_type" text,
	"subject_id" uuid,
	"payload" jsonb NOT NULL,
	"email" jsonb,
	"created_at" timestamptz NOT NULL,
	"read_at" timestamptz,
	"done_at" timestamptz,
	"archived_at" timestamptz,
	CONSTRAINT "notification_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "notification_category_check" CHECK ("notification"."category" in ('schedule_changes', 'reminders', 'mentions_comments', 'bulletins', 'tasks', 'admin_reports', 'account_security')),
	CONSTRAINT "notification_urgency_check" CHECK ("notification"."urgency" in ('urgent', 'normal', 'low')),
	CONSTRAINT "notification_origin_check" CHECK ("notification"."origin" in ('report', 'reminder')),
	CONSTRAINT "notification_subject_type_check" CHECK ("notification"."subject_type" in ('event','production')),
	CONSTRAINT "notification_subject_check" CHECK (("notification"."subject_type" is null) = ("notification"."subject_id" is null)),
	CONSTRAINT "notification_payload_check" CHECK (jsonb_typeof("notification"."payload") = 'object'
      and "notification"."payload" ?& array['title','summary']
      and "notification"."payload" - 'title' - 'summary' = '{}'::jsonb
      and jsonb_typeof("notification"."payload"->'title') = 'string'
      and jsonb_typeof("notification"."payload"->'summary') = 'string'
      and char_length("notification"."payload"->>'title') <= 200
      and char_length("notification"."payload"->>'summary') <= 500)
);
--> statement-breakpoint
ALTER TABLE "notification" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "notification_delivery" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"notification_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"status" text NOT NULL,
	"to_address" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_kind" text,
	"error_code" text,
	"provider_message_id" text,
	"message_id" text,
	"captured_mail_id" uuid,
	"sent_at" timestamptz,
	"opened_at" timestamptz,
	"updated_at" timestamptz NOT NULL,
	CONSTRAINT "notification_delivery_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "notification_delivery_channel_check" CHECK ("notification_delivery"."channel" in ('push','email','digest')),
	CONSTRAINT "notification_delivery_status_check" CHECK ("notification_delivery"."status" in ('queued','held','sent','captured','bounced','failed')),
	CONSTRAINT "notification_delivery_error_kind_check" CHECK ("notification_delivery"."error_kind" in ('provider_retryable','provider_rejected','gate_error','live_not_ready')),
	CONSTRAINT "notification_delivery_error_code_check" CHECK ("notification_delivery"."error_code" in ('invalid_message','rejected','throttled','unavailable','auth_failed','config')),
	CONSTRAINT "notification_delivery_attempts_check" CHECK ("notification_delivery"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "notification_delivery" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_recipient_org_person_id_fkey" FOREIGN KEY ("org_id","recipient_org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "notification_delivery_notification_id_fkey" FOREIGN KEY ("org_id","notification_id") REFERENCES "public"."notification"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_delivery" ADD CONSTRAINT "notification_delivery_captured_mail_id_fkey" FOREIGN KEY ("org_id","captured_mail_id") REFERENCES "public"."captured_mail"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_run_recipient_uq" ON "notification" USING btree ("org_id","run_id","recipient_org_person_id");--> statement-breakpoint
CREATE INDEX "notification_cap_idx" ON "notification" USING btree ("org_id","origin_id","recipient_org_person_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_delivery_channel_uq" ON "notification_delivery" USING btree ("org_id","notification_id","channel");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notification" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notification_delivery" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());