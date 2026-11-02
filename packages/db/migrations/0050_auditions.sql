CREATE TABLE "audition" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"ensemble_id" uuid NOT NULL,
	"season_id" uuid NOT NULL,
	"audition_stage_def_id" uuid NOT NULL,
	"section_id" uuid,
	"inquired_at" timestamptz,
	"scheduled_at" timestamptz,
	"audition_notes" text,
	CONSTRAINT "audition_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "audition" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "audition_stage_def" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer NOT NULL,
	"category" text NOT NULL,
	CONSTRAINT "audition_stage_def_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "audition_stage_def_category_check" CHECK ("audition_stage_def"."category" in ('inquiry', 'scheduled', 'auditioned', 'accepted', 'waitlisted', 'declined', 'withdrawn'))
);
--> statement-breakpoint
ALTER TABLE "audition_stage_def" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audition" ADD CONSTRAINT "audition_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audition" ADD CONSTRAINT "audition_ensemble_id_fkey" FOREIGN KEY ("org_id","ensemble_id") REFERENCES "public"."ensemble"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audition" ADD CONSTRAINT "audition_season_id_fkey" FOREIGN KEY ("org_id","season_id") REFERENCES "public"."season"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audition" ADD CONSTRAINT "audition_audition_stage_def_id_fkey" FOREIGN KEY ("org_id","audition_stage_def_id") REFERENCES "public"."audition_stage_def"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audition" ADD CONSTRAINT "audition_section_fkey" FOREIGN KEY ("org_id","section_id","ensemble_id") REFERENCES "public"."section"("org_id","id","ensemble_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audition_key" ON "audition" USING btree ("org_id","org_person_id","ensemble_id","season_id");--> statement-breakpoint
CREATE INDEX "audition_season_stage_idx" ON "audition" USING btree ("org_id","season_id","audition_stage_def_id");--> statement-breakpoint
CREATE UNIQUE INDEX "audition_stage_def_name_idx" ON "audition_stage_def" USING btree ("org_id","name");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audition" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audition_stage_def" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());