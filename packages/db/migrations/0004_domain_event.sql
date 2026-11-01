CREATE TABLE "domain_event" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"source" text NOT NULL,
	"command" text NOT NULL,
	"seq" integer NOT NULL,
	"actor_kind" text,
	"actor_id" uuid,
	"request_id" uuid,
	"xact_id" bigint NOT NULL,
	"occurred_at" timestamptz NOT NULL,
	CONSTRAINT "domain_event_org_id_id_pk" PRIMARY KEY("org_id","id")
);
--> statement-breakpoint
ALTER TABLE "domain_event" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "domain_event_xact_idx" ON "domain_event" USING btree ("org_id","xact_id");--> statement-breakpoint
CREATE INDEX "domain_event_type_idx" ON "domain_event" USING btree ("org_id","type","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "domain_event_xact_seq_key" ON "domain_event" USING btree ("org_id","xact_id","seq");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "domain_event" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());