CREATE TABLE "message_template" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"catalog_version" integer NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"updated_at" timestamptz NOT NULL,
	CONSTRAINT "message_template_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "message_template_kind_check" CHECK ("message_template"."kind" in ('event_relative', 'production_start_relative', 'recurring')),
	CONSTRAINT "message_template_name_check" CHECK (char_length("message_template"."name") between 1 and 120),
	CONSTRAINT "message_template_subject_check" CHECK (char_length("message_template"."subject") between 1 and 500),
	CONSTRAINT "message_template_body_check" CHECK (char_length("message_template"."body") <= 20000),
	CONSTRAINT "message_template_version_check" CHECK ("message_template"."catalog_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "message_template" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "message_template_name_idx" ON "message_template" USING btree ("org_id","name");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "message_template" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());