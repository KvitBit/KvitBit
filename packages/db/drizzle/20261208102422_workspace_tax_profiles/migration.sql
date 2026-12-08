CREATE TABLE "workspace_tax_profiles" (
	"workspace_id" uuid PRIMARY KEY,
	"profile" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspace_tax_profiles" ADD CONSTRAINT "workspace_tax_profiles_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;