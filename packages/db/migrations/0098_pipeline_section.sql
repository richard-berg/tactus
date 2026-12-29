CREATE TABLE "pipeline_section" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"sort_order" integer NOT NULL,
	"emphasis" text NOT NULL,
	"preset_key" text,
	CONSTRAINT "pipeline_section_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "pipeline_section_emphasis_check" CHECK ("pipeline_section"."emphasis" in ('action','info')),
	CONSTRAINT "pipeline_section_preset_key_check" CHECK ("pipeline_section"."preset_key" in ('next_undecided','returners','joining_auditionees','uncommitted_auditionees','departures'))
);
--> statement-breakpoint
ALTER TABLE "pipeline_section" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pipeline_section" ADD CONSTRAINT "pipeline_section_group_id_fkey" FOREIGN KEY ("org_id","group_id") REFERENCES "public"."person_group"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pipeline_section_group_idx" ON "pipeline_section" USING btree ("org_id","group_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pipeline_section_order_idx" ON "pipeline_section" USING btree ("org_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "pipeline_section_preset_idx" ON "pipeline_section" USING btree ("org_id","preset_key") WHERE "pipeline_section"."preset_key" is not null;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "pipeline_section" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());