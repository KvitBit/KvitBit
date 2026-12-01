ALTER TABLE "contacts" ADD COLUMN "default_email_texts" jsonb;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "body" text;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "email_texts" jsonb;