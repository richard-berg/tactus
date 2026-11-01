CREATE TABLE "ensemble" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ensemble_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "ensemble" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "season" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	CONSTRAINT "season_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "season_dates_check" CHECK ("season"."ends_on" >= "season"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "season" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "section" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"ensemble_id" uuid NOT NULL,
	"name" text NOT NULL,
	"abbreviation" text,
	"color" text NOT NULL,
	"sort_order" integer NOT NULL,
	"parent_section_id" uuid,
	"retired_at" timestamptz,
	CONSTRAINT "section_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "section_ensemble_key" UNIQUE("org_id","id","ensemble_id"),
	CONSTRAINT "section_color_check" CHECK ("section"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "section_parent_check" CHECK ("section"."parent_section_id" <> "section"."id")
);
--> statement-breakpoint
ALTER TABLE "section" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "section_assignment" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"ensemble_id" uuid NOT NULL,
	"section_id" uuid NOT NULL,
	"valid_during" "tstzrange" NOT NULL,
	CONSTRAINT "section_assignment_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "section_assignment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "section" ADD CONSTRAINT "section_ensemble_id_fkey" FOREIGN KEY ("org_id","ensemble_id") REFERENCES "public"."ensemble"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "section" ADD CONSTRAINT "section_parent_fkey" FOREIGN KEY ("org_id","parent_section_id","ensemble_id") REFERENCES "public"."section"("org_id","id","ensemble_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "section_assignment" ADD CONSTRAINT "section_assignment_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "section_assignment" ADD CONSTRAINT "section_assignment_section_id_ensemble_id_fkey" FOREIGN KEY ("org_id","section_id","ensemble_id") REFERENCES "public"."section"("org_id","id","ensemble_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ensemble_name_idx" ON "ensemble" USING btree ("org_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "ensemble_default_idx" ON "ensemble" USING btree ("org_id","is_default") WHERE "ensemble"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "season_name_idx" ON "season" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "season_starts_idx" ON "season" USING btree ("org_id","starts_on");--> statement-breakpoint
CREATE UNIQUE INDEX "section_name_idx" ON "section" USING btree ("org_id","ensemble_id","name");--> statement-breakpoint
CREATE INDEX "section_parent_idx" ON "section" USING btree ("org_id","parent_section_id");--> statement-breakpoint
CREATE INDEX "section_assignment_section_idx" ON "section_assignment" USING btree ("org_id","section_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "ensemble" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "season" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "section" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "section_assignment" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());