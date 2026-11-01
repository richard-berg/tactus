CREATE TABLE "attendance" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"attendance_value_def_id" uuid NOT NULL,
	"source" text NOT NULL,
	"attendance_note" text,
	"recorded_at" timestamptz NOT NULL,
	CONSTRAINT "attendance_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "attendance_source_check" CHECK ("attendance"."source" in ('admin', 'kiosk', 'qr', 'leave', 'import'))
);
--> statement-breakpoint
ALTER TABLE "attendance" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "attendance_value_def" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"sort_order" integer NOT NULL,
	"category" text NOT NULL,
	"credit" numeric(4, 3),
	"flag_in_debrief" boolean DEFAULT false NOT NULL,
	CONSTRAINT "attendance_value_def_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "attendance_value_def_color_check" CHECK ("attendance_value_def"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "attendance_value_def_category_check" CHECK ("attendance_value_def"."category" in ('present', 'partial', 'absent', 'excused')),
	CONSTRAINT "attendance_value_def_credit_check" CHECK ("attendance_value_def"."credit" between 0 and 1)
);
--> statement-breakpoint
ALTER TABLE "attendance_value_def" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "rsvp" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"value" text NOT NULL,
	"note" text,
	"source" text NOT NULL,
	"recorded_at" timestamptz NOT NULL,
	CONSTRAINT "rsvp_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "rsvp_value_check" CHECK ("rsvp"."value" in ('yes', 'no', 'maybe', 'partial', 'virtual')),
	CONSTRAINT "rsvp_source_check" CHECK ("rsvp"."source" in ('self', 'admin', 'import', 'automation'))
);
--> statement-breakpoint
ALTER TABLE "rsvp" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_event_id_fkey" FOREIGN KEY ("org_id","event_id") REFERENCES "public"."event"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_attendance_value_def_id_fkey" FOREIGN KEY ("org_id","attendance_value_def_id") REFERENCES "public"."attendance_value_def"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvp" ADD CONSTRAINT "rsvp_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rsvp" ADD CONSTRAINT "rsvp_event_id_fkey" FOREIGN KEY ("org_id","event_id") REFERENCES "public"."event"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_key" ON "attendance" USING btree ("org_id","org_person_id","event_id");--> statement-breakpoint
CREATE INDEX "attendance_event_idx" ON "attendance" USING btree ("org_id","event_id");--> statement-breakpoint
CREATE INDEX "attendance_value_def_idx" ON "attendance" USING btree ("org_id","attendance_value_def_id");--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_value_def_name_idx" ON "attendance_value_def" USING btree ("org_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "rsvp_key" ON "rsvp" USING btree ("org_id","org_person_id","event_id");--> statement-breakpoint
CREATE INDEX "rsvp_event_idx" ON "rsvp" USING btree ("org_id","event_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "attendance_value_def" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "rsvp" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());