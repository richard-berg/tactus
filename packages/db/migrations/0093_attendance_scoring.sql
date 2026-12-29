ALTER TABLE "production" ADD COLUMN "cancelled_at" timestamptz;--> statement-breakpoint
ALTER TABLE "rsvp" ADD COLUMN "answer_changed_at" timestamptz;--> statement-breakpoint
ALTER TABLE "rsvp" ADD COLUMN "answer_imported" boolean;