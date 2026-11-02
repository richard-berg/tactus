CREATE TABLE "policy_binding" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"policy" text NOT NULL,
	"audience" jsonb NOT NULL,
	CONSTRAINT "policy_binding_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "policy_binding_policy_check" CHECK ("policy_binding"."policy" in ('login_access', 'directory_listing', 'attendance_tracked'))
);
--> statement-breakpoint
ALTER TABLE "policy_binding" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "policy_binding_policy_key" ON "policy_binding" USING btree ("org_id","policy");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "policy_binding" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());