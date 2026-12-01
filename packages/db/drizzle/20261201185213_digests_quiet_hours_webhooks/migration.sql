CREATE TYPE "digest_mode" AS ENUM('instant', 'daily', 'weekly', 'off');--> statement-breakpoint
ALTER TYPE "delivery_status" ADD VALUE 'deferred';--> statement-breakpoint
ALTER TYPE "notification_channel" ADD VALUE 'webhook';--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"user_id" text PRIMARY KEY,
	"time_zone" text DEFAULT 'Europe/Prague' NOT NULL,
	"quiet_hours_enabled" boolean DEFAULT false NOT NULL,
	"quiet_hours_start" text,
	"quiet_hours_end" text,
	"last_daily_digest_at" timestamp with time zone,
	"last_weekly_digest_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_settings_quiet_hours_format" CHECK (("quiet_hours_start" is null or "quiet_hours_start" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') and ("quiet_hours_end" is null or "quiet_hours_end" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')),
	CONSTRAINT "notification_settings_quiet_hours_complete" CHECK (not "quiet_hours_enabled" or ("quiet_hours_start" is not null and "quiet_hours_end" is not null))
);
--> statement-breakpoint
CREATE TABLE "workspace_notification_preferences" (
	"workspace_id" uuid,
	"user_id" text,
	"topic" text,
	"channel" "notification_channel",
	"enabled" boolean NOT NULL,
	"digest_mode" "digest_mode" DEFAULT 'instant'::"digest_mode" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_notification_preferences_pk" PRIMARY KEY("workspace_id","user_id","topic","channel")
);
--> statement-breakpoint
CREATE TABLE "workspace_webhooks" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"topics" text[] NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_delivered_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_webhooks_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "workspace_webhooks_https" CHECK ("url" like 'https://%')
);
--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "deliver_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD COLUMN "digest_mode" "digest_mode" DEFAULT 'instant'::"digest_mode" NOT NULL;--> statement-breakpoint
CREATE INDEX "notification_deliveries_deferred_idx" ON "notification_deliveries" ("deliver_after") WHERE "deliver_after" is not null;--> statement-breakpoint
CREATE INDEX "workspace_notification_preferences_user_idx" ON "workspace_notification_preferences" ("user_id");--> statement-breakpoint
CREATE INDEX "workspace_webhooks_workspace_idx" ON "workspace_webhooks" ("workspace_id");--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_notification_preferences" ADD CONSTRAINT "workspace_notification_preferences_QqtwCjWcdrib_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_notification_preferences" ADD CONSTRAINT "workspace_notification_preferences_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_notification_preferences" ADD CONSTRAINT "workspace_notification_preferences_membership_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "memberships"("workspace_id","user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD CONSTRAINT "workspace_webhooks_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_not_deferred" CHECK ("status"::text <> 'deferred');--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_deferred_has_deliver_after" CHECK ("status"::text <> 'deferred' or "deliver_after" is not null);