CREATE TABLE "attendance_policy_adoption" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"production_id" uuid NOT NULL,
	CONSTRAINT "attendance_policy_adoption_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "attendance_policy_adoption" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_policy_version" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"ladder_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"effective_at" timestamptz NOT NULL,
	"recorded_at" timestamptz NOT NULL,
	"baseline" boolean NOT NULL,
	"definition" jsonb NOT NULL,
	CONSTRAINT "attendance_policy_version_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "attendance_policy_revision_check" CHECK ("attendance_policy_version"."revision" >= 1 and (not "attendance_policy_version"."baseline" or "attendance_policy_version"."revision" = 1))
);
--> statement-breakpoint
ALTER TABLE "attendance_policy_version" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance_policy_adoption" ADD CONSTRAINT "attendance_policy_adoption_version_id_fkey" FOREIGN KEY ("org_id","version_id") REFERENCES "public"."attendance_policy_version"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_policy_adoption" ADD CONSTRAINT "attendance_policy_adoption_production_id_fkey" FOREIGN KEY ("org_id","production_id") REFERENCES "public"."production"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_policy_version" ADD CONSTRAINT "attendance_policy_version_ladder_id_fkey" FOREIGN KEY ("org_id","ladder_id") REFERENCES "public"."escalation_ladder"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_policy_adoption_uq" ON "attendance_policy_adoption" USING btree ("org_id","version_id","production_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_policy_revision_uq" ON "attendance_policy_version" USING btree ("org_id","ladder_id","revision");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance_policy_adoption" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance_policy_version" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());