ALTER TABLE "deliveries" ADD COLUMN "body" text;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "email_link_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "email_texts" jsonb;