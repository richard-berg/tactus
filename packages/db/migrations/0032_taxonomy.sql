CREATE TABLE "group_membership" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"group_kind" text DEFAULT 'manual' NOT NULL,
	"org_person_id" uuid NOT NULL,
	"valid_during" "tstzrange" NOT NULL,
	CONSTRAINT "group_membership_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "group_membership_group_kind_check" CHECK ("group_membership"."group_kind" = 'manual')
);
--> statement-breakpoint
ALTER TABLE "group_membership" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "person_group" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"expression" jsonb,
	CONSTRAINT "person_group_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "person_group_kind_key" UNIQUE("org_id","id","kind"),
	CONSTRAINT "person_group_kind_check" CHECK ("person_group"."kind" in ('manual', 'expression')),
	CONSTRAINT "person_group_expression_check" CHECK (("person_group"."kind" = 'expression') = ("person_group"."expression" is not null))
);
--> statement-breakpoint
ALTER TABLE "person_group" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "position" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" text,
	"max_holders" integer,
	CONSTRAINT "position_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "position_max_holders_check" CHECK ("position"."max_holders" > 0)
);
--> statement-breakpoint
ALTER TABLE "position" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "position_holder" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"valid_during" "tstzrange" NOT NULL,
	CONSTRAINT "position_holder_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "position_holder" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "role_assignment" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"org_person_id" uuid NOT NULL,
	"role" text NOT NULL,
	"scope_group_id" uuid,
	"production_id" uuid,
	"scope_key" uuid GENERATED ALWAYS AS (coalesce(scope_group_id, production_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED NOT NULL,
	"valid_during" "tstzrange" NOT NULL,
	CONSTRAINT "role_assignment_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "role_assignment_role_check" CHECK ("role_assignment"."role" in ('org_admin', 'member', 'section_leader', 'production_manager', 'librarian', 'membership_coordinator')),
	CONSTRAINT "role_assignment_production_check" CHECK (("role_assignment"."role" = 'production_manager') = ("role_assignment"."production_id" is not null)),
	CONSTRAINT "role_assignment_scope_check" CHECK ("role_assignment"."role" not in ('org_admin', 'member', 'production_manager') or "role_assignment"."scope_group_id" is null)
);
--> statement-breakpoint
ALTER TABLE "role_assignment" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "org_settings" ADD COLUMN "help_position_id" uuid;--> statement-breakpoint
ALTER TABLE "group_membership" ADD CONSTRAINT "group_membership_group_fkey" FOREIGN KEY ("org_id","group_id","group_kind") REFERENCES "public"."person_group"("org_id","id","kind") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_membership" ADD CONSTRAINT "group_membership_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_holder" ADD CONSTRAINT "position_holder_position_id_fkey" FOREIGN KEY ("org_id","position_id") REFERENCES "public"."position"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_holder" ADD CONSTRAINT "position_holder_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_org_person_id_fkey" FOREIGN KEY ("org_id","org_person_id") REFERENCES "public"."org_person"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_scope_group_id_fkey" FOREIGN KEY ("org_id","scope_group_id") REFERENCES "public"."person_group"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_assignment" ADD CONSTRAINT "role_assignment_production_id_fkey" FOREIGN KEY ("org_id","production_id") REFERENCES "public"."production"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_membership_org_person_idx" ON "group_membership" USING btree ("org_id","org_person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "person_group_name_idx" ON "person_group" USING btree ("org_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "position_name_idx" ON "position" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "position_holder_org_person_idx" ON "position_holder" USING btree ("org_id","org_person_id");--> statement-breakpoint
CREATE INDEX "role_assignment_org_person_idx" ON "role_assignment" USING btree ("org_id","org_person_id");--> statement-breakpoint
CREATE INDEX "role_assignment_role_idx" ON "role_assignment" USING btree ("org_id","role");--> statement-breakpoint
ALTER TABLE "org_settings" ADD CONSTRAINT "org_settings_help_position_id_fkey" FOREIGN KEY ("org_id","help_position_id") REFERENCES "public"."position"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "group_membership" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "person_group" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "position" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "position_holder" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "role_assignment" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());