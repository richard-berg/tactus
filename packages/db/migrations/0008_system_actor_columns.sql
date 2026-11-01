ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_actor_kind_check";--> statement-breakpoint
ALTER TABLE "global_audit_log" DROP CONSTRAINT "global_audit_log_actor_kind_check";--> statement-breakpoint
ALTER TABLE "audit_log" ADD COLUMN "actor_purpose" text;--> statement-breakpoint
ALTER TABLE "domain_event" ADD COLUMN "actor_purpose" text;--> statement-breakpoint
ALTER TABLE "global_audit_log" ADD COLUMN "actor_purpose" text;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_purpose_check" CHECK (("audit_log"."actor_kind" is not distinct from 'system') = ("audit_log"."actor_purpose" is not null));--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_kind_check" CHECK ("audit_log"."actor_kind" in ('person', 'service_account', 'credential', 'anonymous', 'system'));--> statement-breakpoint
ALTER TABLE "domain_event" ADD CONSTRAINT "domain_event_actor_purpose_check" CHECK (("domain_event"."actor_kind" is not distinct from 'system') = ("domain_event"."actor_purpose" is not null));--> statement-breakpoint
ALTER TABLE "global_audit_log" ADD CONSTRAINT "global_audit_log_actor_purpose_check" CHECK (("global_audit_log"."actor_kind" is not distinct from 'system') = ("global_audit_log"."actor_purpose" is not null));--> statement-breakpoint
ALTER TABLE "global_audit_log" ADD CONSTRAINT "global_audit_log_actor_kind_check" CHECK ("global_audit_log"."actor_kind" in ('person', 'service_account', 'credential', 'anonymous', 'system'));