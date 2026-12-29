CREATE TABLE "captured_mail" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"origin" text NOT NULL,
	"origin_id" uuid,
	"reason" text NOT NULL,
	"as_of" timestamptz,
	"intended_recipients" text[] NOT NULL,
	"from_header" text NOT NULL,
	"reply_to" text[] NOT NULL,
	"subject" text NOT NULL,
	"text_body" text NOT NULL,
	"html_body" text,
	"headers" jsonb NOT NULL,
	"idempotency_key" text,
	"captured_at" timestamptz NOT NULL,
	CONSTRAINT "captured_mail_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "captured_mail_origin_check" CHECK ("captured_mail"."origin" in ('report', 'reminder', 'list', 'notification')),
	CONSTRAINT "captured_mail_reason_check" CHECK ("captured_mail"."reason" in ('not_allowlisted', 'replay')),
	CONSTRAINT "captured_mail_as_of_check" CHECK (("captured_mail"."reason" = 'replay') = ("captured_mail"."as_of" is not null)),
	CONSTRAINT "captured_mail_recipients_check" CHECK (cardinality("captured_mail"."intended_recipients") >= 1)
);
--> statement-breakpoint
ALTER TABLE "captured_mail" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "mail_allowlist_entry" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"address" text NOT NULL,
	"note" text,
	"created_at" timestamptz NOT NULL,
	CONSTRAINT "mail_allowlist_entry_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "mail_allowlist_entry_address_check" CHECK ("mail_allowlist_entry"."address" = lower(btrim("mail_allowlist_entry"."address")) and length("mail_allowlist_entry"."address") between 3 and 254 and "mail_allowlist_entry"."address" ~ '^[^@]+@[^@]+$'),
	CONSTRAINT "mail_allowlist_entry_note_check" CHECK (length("mail_allowlist_entry"."note") <= 200)
);
--> statement-breakpoint
ALTER TABLE "mail_allowlist_entry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "captured_mail_idempotency_key" ON "captured_mail" USING btree ("org_id","idempotency_key") WHERE "captured_mail"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "mail_allowlist_entry_address_key" ON "mail_allowlist_entry" USING btree ("org_id","address");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "captured_mail" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mail_allowlist_entry" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());