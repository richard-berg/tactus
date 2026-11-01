CREATE TABLE "custom_field_def" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"entity" text NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"type" text NOT NULL,
	"data_class" text NOT NULL,
	"visibility" text NOT NULL,
	"member_editable" boolean NOT NULL,
	"options" jsonb,
	"sort_order" integer NOT NULL,
	"retired_at" timestamptz,
	CONSTRAINT "custom_field_def_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "custom_field_def_entity_check" CHECK ("custom_field_def"."entity" in ('org_person', 'production', 'event')),
	CONSTRAINT "custom_field_def_key_check" CHECK ("custom_field_def"."key" ~ '^[a-z][a-z0-9_]{0,39}$'),
	CONSTRAINT "custom_field_def_label_check" CHECK (char_length("custom_field_def"."label") between 1 and 80),
	CONSTRAINT "custom_field_def_type_check" CHECK ("custom_field_def"."type" in ('text', 'number', 'date', 'select', 'multi_select', 'boolean', 'person_ref')),
	CONSTRAINT "custom_field_def_data_class_check" CHECK ("custom_field_def"."data_class" in ('directory', 'personal', 'sensitive')),
	CONSTRAINT "custom_field_def_visibility_check" CHECK ("custom_field_def"."visibility" in ('members', 'admins')),
	CONSTRAINT "custom_field_def_sensitive_visibility_check" CHECK ("custom_field_def"."data_class" <> 'sensitive' or "custom_field_def"."visibility" = 'admins'),
	CONSTRAINT "custom_field_def_sensitive_editable_check" CHECK ("custom_field_def"."data_class" <> 'sensitive' or not "custom_field_def"."member_editable"),
	CONSTRAINT "custom_field_def_options_check" CHECK (case when "custom_field_def"."type" in ('select', 'multi_select')
        then coalesce(jsonb_typeof("custom_field_def"."options") = 'array', false)
        else "custom_field_def"."options" is null end)
);
--> statement-breakpoint
ALTER TABLE "custom_field_def" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "org_person" ADD COLUMN "custom" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "custom_field_def_key_idx" ON "custom_field_def" USING btree ("org_id","entity","key");--> statement-breakpoint
CREATE INDEX "org_person_custom_idx" ON "org_person" USING gin ("org_id","custom" jsonb_path_ops);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "custom_field_def" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());