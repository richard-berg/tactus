CREATE TABLE "auth_passkey" (
	"id" uuid PRIMARY KEY NOT NULL,
	"person_id" uuid NOT NULL,
	"name" text,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"counter" bigint NOT NULL,
	"device_type" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"transports" text,
	"aaguid" text,
	"created_at" timestamptz NOT NULL,
	CONSTRAINT "auth_passkey_name_length" CHECK (char_length("auth_passkey"."name") <= 60),
	CONSTRAINT "auth_passkey_counter_range" CHECK ("auth_passkey"."counter" between 0 and 4294967295)
);
--> statement-breakpoint
ALTER TABLE "auth_passkey" ADD CONSTRAINT "auth_passkey_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_passkey_person_idx" ON "auth_passkey" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "auth_passkey_credential_key" ON "auth_passkey" USING btree ("credential_id");