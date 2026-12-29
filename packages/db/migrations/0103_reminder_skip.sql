CREATE TABLE "reminder_skip" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"occurrence_key" text NOT NULL,
	"fires_at" timestamptz NOT NULL,
	CONSTRAINT "reminder_skip_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "reminder_skip" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "reminder_skip" ADD CONSTRAINT "reminder_skip_rule_id_fkey" FOREIGN KEY ("org_id","rule_id") REFERENCES "public"."reminder_rule"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_skip_uq" ON "reminder_skip" USING btree ("org_id","rule_id","occurrence_key","fires_at");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "reminder_skip" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());