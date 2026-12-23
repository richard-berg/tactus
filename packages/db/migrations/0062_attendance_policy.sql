CREATE TABLE "escalation_ladder" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"ensemble_id" uuid NOT NULL,
	"name" text NOT NULL,
	"scope" text NOT NULL,
	"window_days" integer,
	"at_risk_threshold" numeric(6, 2),
	"at_risk_counts_projected" boolean DEFAULT true NOT NULL,
	CONSTRAINT "escalation_ladder_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "escalation_ladder_name_check" CHECK (char_length("escalation_ladder"."name") between 1 and 80),
	CONSTRAINT "escalation_ladder_scope_check" CHECK ("escalation_ladder"."scope" in ('production', 'season', 'rolling_window')),
	CONSTRAINT "escalation_ladder_window_check" CHECK (("escalation_ladder"."window_days" is not null) = ("escalation_ladder"."scope" = 'rolling_window') and "escalation_ladder"."window_days" between 1 and 366),
	CONSTRAINT "escalation_ladder_at_risk_check" CHECK ("escalation_ladder"."at_risk_threshold" > 0)
);
--> statement-breakpoint
ALTER TABLE "escalation_ladder" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "escalation_step" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"ladder_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"threshold" numeric(6, 2) NOT NULL,
	"name" text NOT NULL,
	"guidance" text NOT NULL,
	CONSTRAINT "escalation_step_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "escalation_step_position_check" CHECK ("escalation_step"."position" >= 1),
	CONSTRAINT "escalation_step_threshold_check" CHECK ("escalation_step"."threshold" > 0),
	CONSTRAINT "escalation_step_name_check" CHECK (char_length("escalation_step"."name") between 1 and 80),
	CONSTRAINT "escalation_step_guidance_check" CHECK (char_length("escalation_step"."guidance") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "escalation_step" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "escalation_ladder" ADD CONSTRAINT "escalation_ladder_ensemble_id_fkey" FOREIGN KEY ("org_id","ensemble_id") REFERENCES "public"."ensemble"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "escalation_step" ADD CONSTRAINT "escalation_step_ladder_id_fkey" FOREIGN KEY ("org_id","ladder_id") REFERENCES "public"."escalation_ladder"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "escalation_ladder_ensemble_uq" ON "escalation_ladder" USING btree ("org_id","ensemble_id");--> statement-breakpoint
CREATE UNIQUE INDEX "escalation_step_position_uq" ON "escalation_step" USING btree ("org_id","ladder_id","position");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "escalation_ladder" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "escalation_step" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());