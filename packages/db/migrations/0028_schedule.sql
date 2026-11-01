CREATE TABLE "event" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"production_id" uuid,
	"event_type_id" uuid NOT NULL,
	"title" text NOT NULL,
	"starts_at" timestamptz NOT NULL,
	"ends_at" timestamptz NOT NULL,
	"time_zone" text NOT NULL,
	"all_day" boolean DEFAULT false NOT NULL,
	"start_date" date,
	"end_date" date,
	"call_at" timestamptz,
	"location" text,
	"status" text NOT NULL,
	"public" boolean DEFAULT false NOT NULL,
	"weight_override" numeric(5, 2),
	"invitation_mode_override" text,
	"schedule_changed_at" timestamptz,
	"custom" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "event_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "event_production_key" UNIQUE("org_id","id","production_id"),
	CONSTRAINT "event_range_check" CHECK ("event"."ends_at" > "event"."starts_at"),
	CONSTRAINT "event_time_zone_check" CHECK ("event"."time_zone" <> ''),
	CONSTRAINT "event_all_day_check" CHECK ("event"."all_day" = ("event"."start_date" is not null and "event"."end_date" is not null)
        and ("event"."start_date" is null) = ("event"."end_date" is null)),
	CONSTRAINT "event_dates_check" CHECK ("event"."end_date" >= "event"."start_date"),
	CONSTRAINT "event_call_check" CHECK ("event"."call_at" is null or (not "event"."all_day" and "event"."call_at" <= "event"."starts_at")),
	CONSTRAINT "event_status_check" CHECK ("event"."status" in ('scheduled', 'tentative', 'cancelled')),
	CONSTRAINT "event_weight_override_check" CHECK ("event"."weight_override" >= 0),
	CONSTRAINT "event_invitation_mode_override_check" CHECK ("event"."invitation_mode_override" in ('calendar_only', 'rsvp', 'must_attend', 'may_apply'))
);
--> statement-breakpoint
ALTER TABLE "event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "event_type" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"tracks_attendance" boolean NOT NULL,
	"default_weight" numeric(5, 2) NOT NULL,
	"default_invitation_mode" text NOT NULL,
	CONSTRAINT "event_type_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "event_type_color_check" CHECK ("event_type"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "event_type_default_weight_check" CHECK ("event_type"."default_weight" >= 0),
	CONSTRAINT "event_type_default_invitation_mode_check" CHECK ("event_type"."default_invitation_mode" in ('calendar_only', 'rsvp', 'must_attend', 'may_apply'))
);
--> statement-breakpoint
ALTER TABLE "event_type" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "production" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"ensemble_id" uuid NOT NULL,
	"season_id" uuid NOT NULL,
	"name" text NOT NULL,
	"state" text NOT NULL,
	"invitation_mode_override" text,
	"custom" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "production_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "production_ensemble_key" UNIQUE("org_id","id","ensemble_id"),
	CONSTRAINT "production_state_check" CHECK ("production"."state" in ('proposed', 'polling', 'confirmed', 'completed', 'cancelled')),
	CONSTRAINT "production_invitation_mode_override_check" CHECK ("production"."invitation_mode_override" in ('calendar_only', 'rsvp', 'must_attend', 'may_apply'))
);
--> statement-breakpoint
ALTER TABLE "production" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_production_id_fkey" FOREIGN KEY ("org_id","production_id") REFERENCES "public"."production"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event" ADD CONSTRAINT "event_event_type_id_fkey" FOREIGN KEY ("org_id","event_type_id") REFERENCES "public"."event_type"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production" ADD CONSTRAINT "production_ensemble_id_fkey" FOREIGN KEY ("org_id","ensemble_id") REFERENCES "public"."ensemble"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production" ADD CONSTRAINT "production_season_id_fkey" FOREIGN KEY ("org_id","season_id") REFERENCES "public"."season"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_starts_idx" ON "event" USING btree ("org_id","starts_at");--> statement-breakpoint
CREATE INDEX "event_production_starts_idx" ON "event" USING btree ("org_id","production_id","starts_at");--> statement-breakpoint
CREATE INDEX "event_event_type_idx" ON "event" USING btree ("org_id","event_type_id");--> statement-breakpoint
CREATE INDEX "event_custom_idx" ON "event" USING gin ("org_id","custom" jsonb_path_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "event_type_name_idx" ON "event_type" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "production_season_idx" ON "production" USING btree ("org_id","season_id");--> statement-breakpoint
CREATE INDEX "production_ensemble_state_idx" ON "production" USING btree ("org_id","ensemble_id","state");--> statement-breakpoint
CREATE INDEX "production_custom_idx" ON "production" USING gin ("org_id","custom" jsonb_path_ops);--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "event" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "event_type" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "production" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());