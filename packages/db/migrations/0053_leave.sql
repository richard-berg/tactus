CREATE TABLE "leave" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"leave_reason" text,
	"status" text NOT NULL,
	"approver_org_person_id" uuid,
	"approved_at" timestamptz,
	"ended_at" timestamptz,
	CONSTRAINT "leave_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "leave_dates_check" CHECK ("leave"."ends_on" >= "leave"."starts_on"),
	CONSTRAINT "leave_status_check" CHECK ("leave"."status" in ('requested', 'approved', 'denied', 'withdrawn')),
	CONSTRAINT "leave_ended_check" CHECK ("leave"."ended_at" is null or "leave"."approved_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "leave" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "attendance" ADD COLUMN "leave_id" uuid;--> statement-breakpoint
ALTER TABLE "org_settings" ADD COLUMN "leave_attendance_value_id" uuid;--> statement-breakpoint
ALTER TABLE "leave" ADD CONSTRAINT "leave_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave" ADD CONSTRAINT "leave_approver_org_person_id_fkey" FOREIGN KEY ("org_id","approver_org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leave_org_person_idx" ON "leave" USING btree ("org_id","org_person_id");--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_leave_id_fkey" FOREIGN KEY ("org_id","leave_id") REFERENCES "public"."leave"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_settings" ADD CONSTRAINT "org_settings_leave_attendance_value_id_fkey" FOREIGN KEY ("org_id","leave_attendance_value_id") REFERENCES "public"."attendance_value_def"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attendance_leave_idx" ON "attendance" USING btree ("org_id","leave_id");--> statement-breakpoint
ALTER TABLE "attendance" ADD CONSTRAINT "attendance_leave_check" CHECK (("attendance"."source" = 'leave') = ("attendance"."leave_id" is not null));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "leave" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());