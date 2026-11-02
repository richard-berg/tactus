CREATE TABLE "production_section_override" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"production_id" uuid NOT NULL,
	"ensemble_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	CONSTRAINT "production_section_override_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "production_section_override" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "roster_entry" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"production_id" uuid NOT NULL,
	"roster_state_def_id" uuid NOT NULL,
	"valid_during" "tstzrange" NOT NULL,
	CONSTRAINT "roster_entry_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "roster_entry" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "roster_event_override" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"production_id" uuid NOT NULL,
	"category" text NOT NULL,
	CONSTRAINT "roster_event_override_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "roster_event_override_category_check" CHECK ("roster_event_override"."category" in ('on_roster', 'off_roster'))
);
--> statement-breakpoint
ALTER TABLE "roster_event_override" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "roster_state_def" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"sort_order" integer NOT NULL,
	"category" text NOT NULL,
	CONSTRAINT "roster_state_def_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "roster_state_def_color_check" CHECK ("roster_state_def"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "roster_state_def_category_check" CHECK ("roster_state_def"."category" in ('candidate', 'on_roster', 'off_roster'))
);
--> statement-breakpoint
ALTER TABLE "roster_state_def" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "production_section_override" ADD CONSTRAINT "production_section_override_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_section_override" ADD CONSTRAINT "production_section_override_production_fkey" FOREIGN KEY ("org_id","production_id","ensemble_id") REFERENCES "public"."production"("org_id","id","ensemble_id") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "production_section_override" ADD CONSTRAINT "production_section_override_section_fkey" FOREIGN KEY ("org_id","section_id","ensemble_id") REFERENCES "public"."section"("org_id","id","ensemble_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_production_id_fkey" FOREIGN KEY ("org_id","production_id") REFERENCES "public"."production"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_entry" ADD CONSTRAINT "roster_entry_roster_state_def_id_fkey" FOREIGN KEY ("org_id","roster_state_def_id") REFERENCES "public"."roster_state_def"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_event_override" ADD CONSTRAINT "roster_event_override_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_event_override" ADD CONSTRAINT "roster_event_override_event_fkey" FOREIGN KEY ("org_id","event_id","production_id") REFERENCES "public"."event"("org_id","id","production_id") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "production_section_override_key" ON "production_section_override" USING btree ("org_id","org_person_id","production_id");--> statement-breakpoint
CREATE INDEX "production_section_override_production_idx" ON "production_section_override" USING btree ("org_id","production_id");--> statement-breakpoint
CREATE INDEX "roster_entry_production_idx" ON "roster_entry" USING btree ("org_id","production_id");--> statement-breakpoint
CREATE INDEX "roster_entry_state_idx" ON "roster_entry" USING btree ("org_id","roster_state_def_id");--> statement-breakpoint
CREATE UNIQUE INDEX "roster_event_override_key" ON "roster_event_override" USING btree ("org_id","org_person_id","event_id");--> statement-breakpoint
CREATE INDEX "roster_event_override_event_idx" ON "roster_event_override" USING btree ("org_id","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "roster_state_def_name_idx" ON "roster_state_def" USING btree ("org_id","name");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "production_section_override" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "roster_entry" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "roster_event_override" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "roster_state_def" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());