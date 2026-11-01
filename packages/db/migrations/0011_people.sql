CREATE TABLE "org" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"home_region" text NOT NULL,
	"time_zone" text NOT NULL,
	"locale" text NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "org_home_region_check" CHECK ("org"."home_region" in ('us')),
	CONSTRAINT "org_status_check" CHECK ("org"."status" in ('evaluation', 'live'))
);
--> statement-breakpoint
CREATE TABLE "org_person" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"person_id" uuid,
	"given_name" text NOT NULL,
	"family_name" text,
	"preferred_name" text,
	"pronouns" text,
	"bio" text,
	"email" text,
	"phone" text,
	"address" jsonb,
	"birthday" date,
	"shared_fields" text[] NOT NULL,
	"overridden_fields" text[] NOT NULL,
	CONSTRAINT "org_person_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "org_person_shared_fields_check" CHECK ("org_person"."shared_fields" <@ array['name', 'pronouns', 'email', 'phone', 'address', 'birthday', 'bio']::text[]),
	CONSTRAINT "org_person_overridden_fields_check" CHECK ("org_person"."overridden_fields" <@ array['name', 'pronouns', 'email', 'phone', 'address', 'birthday', 'bio']::text[])
);
--> statement-breakpoint
ALTER TABLE "org_person" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "org_settings" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"rsvp_partial_enabled" boolean NOT NULL,
	"rsvp_virtual_enabled" boolean NOT NULL,
	"leave_approval_required" boolean NOT NULL,
	"absence_rounding" text NOT NULL,
	CONSTRAINT "org_settings_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "org_settings_one_per_org_check" CHECK ("org_settings"."id" = "org_settings"."org_id"),
	CONSTRAINT "org_settings_absence_rounding_check" CHECK ("org_settings"."absence_rounding" in ('none', 'floor'))
);
--> statement-breakpoint
ALTER TABLE "org_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person" (
	"id" uuid PRIMARY KEY NOT NULL,
	"given_name" text NOT NULL,
	"family_name" text,
	"preferred_name" text,
	"pronouns" text,
	"bio" text,
	"email" text,
	"phone" text,
	"address" jsonb,
	"birthday" date,
	"time_zone" text,
	"locale" text,
	"hide_declined_events" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person_org_link" (
	"id" uuid PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"linked_org_id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_operator" (
	"id" uuid PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"granted_at" timestamptz NOT NULL
);
--> statement-breakpoint
ALTER TABLE "org_person" ADD CONSTRAINT "org_person_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_person" ADD CONSTRAINT "org_person_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_settings" ADD CONSTRAINT "org_settings_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."org"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_org_link" ADD CONSTRAINT "person_org_link_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person_org_link" ADD CONSTRAINT "person_org_link_linked_org_id_fkey" FOREIGN KEY ("linked_org_id") REFERENCES "public"."org"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_operator" ADD CONSTRAINT "platform_operator_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "org_slug_key" ON "org" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "org_person_person_key" ON "org_person" USING btree ("org_id","person_id") WHERE "org_person"."person_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "person_org_link_person_org_key" ON "person_org_link" USING btree ("person_id","linked_org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "platform_operator_person_key" ON "platform_operator" USING btree ("person_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "org_person" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "org_settings" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());