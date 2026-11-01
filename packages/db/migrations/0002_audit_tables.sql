CREATE TABLE "audit_log" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"table_name" text NOT NULL,
	"row_id" uuid NOT NULL,
	"op" text NOT NULL,
	"old_row" jsonb,
	"new_row" jsonb,
	"changed_columns" text[],
	"actor_kind" text,
	"actor_id" uuid,
	"request_id" uuid,
	"db_role" text NOT NULL,
	"xact_id" bigint NOT NULL,
	"xact_seq" integer NOT NULL,
	"recorded_at" timestamptz NOT NULL,
	CONSTRAINT "audit_log_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "audit_log_op_check" CHECK ("audit_log"."op" in ('insert', 'update', 'delete')),
	CONSTRAINT "audit_log_actor_kind_check" CHECK ("audit_log"."actor_kind" in ('person', 'service_account', 'credential', 'anonymous'))
);
--> statement-breakpoint
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "global_audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"table_name" text NOT NULL,
	"row_id" uuid NOT NULL,
	"op" text NOT NULL,
	"old_row" jsonb,
	"new_row" jsonb,
	"changed_columns" text[],
	"actor_kind" text,
	"actor_id" uuid,
	"request_id" uuid,
	"db_role" text NOT NULL,
	"xact_id" bigint NOT NULL,
	"xact_seq" integer NOT NULL,
	"recorded_at" timestamptz NOT NULL,
	CONSTRAINT "global_audit_log_op_check" CHECK ("global_audit_log"."op" in ('insert', 'update', 'delete')),
	CONSTRAINT "global_audit_log_actor_kind_check" CHECK ("global_audit_log"."actor_kind" in ('person', 'service_account', 'credential', 'anonymous'))
);
--> statement-breakpoint
CREATE INDEX "audit_log_row_idx" ON "audit_log" USING btree ("org_id","table_name","row_id");--> statement-breakpoint
CREATE INDEX "global_audit_log_row_idx" ON "global_audit_log" USING btree ("table_name","row_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "audit_log" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());