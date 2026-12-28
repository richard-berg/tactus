CREATE TABLE "rate_limit_bucket" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"tokens" numeric(12, 4) NOT NULL,
	"updated_at" timestamptz NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "rate_limit_bucket_key" ON "rate_limit_bucket" USING btree ("key");