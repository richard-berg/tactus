CREATE TABLE "audience_member" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	CONSTRAINT "audience_member_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "audience_member" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "audience_refresh" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"status" text NOT NULL,
	"error_code" text,
	"members_as_of" timestamptz NOT NULL,
	"member_count" integer NOT NULL,
	CONSTRAINT "audience_refresh_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "audience_refresh_status_check" CHECK ("audience_refresh"."status" in ('ok', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "audience_refresh" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audience_member" ADD CONSTRAINT "audience_member_group_id_fkey" FOREIGN KEY ("org_id","group_id") REFERENCES "public"."person_group"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audience_member" ADD CONSTRAINT "audience_member_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audience_refresh" ADD CONSTRAINT "audience_refresh_group_id_fkey" FOREIGN KEY ("org_id","group_id") REFERENCES "public"."person_group"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audience_member_key" ON "audience_member" USING btree ("org_id","group_id","org_person_id");--> statement-breakpoint
CREATE INDEX "audience_member_person_idx" ON "audience_member" USING btree ("org_id","org_person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "audience_refresh_group_key" ON "audience_refresh" USING btree ("org_id","group_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audience_member" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audience_refresh" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());