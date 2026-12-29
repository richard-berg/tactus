CREATE TABLE "import_review_cluster" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"cluster_revision" text NOT NULL,
	"preview" jsonb NOT NULL,
	CONSTRAINT "import_review_cluster_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "import_review_cluster_revision_check" CHECK ("import_review_cluster"."cluster_revision" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "import_review_cluster" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "import_review_cluster" ADD CONSTRAINT "import_review_cluster_run_id_fkey" FOREIGN KEY ("org_id","run_id") REFERENCES "public"."import_run"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_review_cluster_revision_idx" ON "import_review_cluster" USING btree ("org_id","run_id","cluster_revision");--> statement-breakpoint
CREATE INDEX "import_review_cluster_page_idx" ON "import_review_cluster" USING btree ("org_id","run_id","id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "import_review_cluster" AS PERMISSIVE FOR ALL TO public USING (org_id = tactus_org_id()) WITH CHECK (org_id = tactus_org_id());