CREATE TYPE "alert_event_status" AS ENUM('pending', 'fanning_out', 'fanned_out', 'failed');--> statement-breakpoint
CREATE TYPE "alert_severity" AS ENUM('info', 'warning', 'critical');--> statement-breakpoint
CREATE TYPE "notification_channel" AS ENUM('in_app', 'email');--> statement-breakpoint
CREATE TABLE "alert_events" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"severity" "alert_severity" NOT NULL,
	"actor_user_id" text,
	"params_json" jsonb NOT NULL,
	"resource_type" text,
	"resource_id" text,
	"dedupe_key" text NOT NULL,
	"status" "alert_event_status" DEFAULT 'pending'::"alert_event_status" NOT NULL,
	"workflow_attempt" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_events_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "alert_events_dedupe_unique" UNIQUE("workspace_id","dedupe_key"),
	CONSTRAINT "alert_events_workflow_attempt_nonnegative" CHECK ("workflow_attempt" >= 0)
);
--> statement-breakpoint
CREATE TABLE "notification_deliveries" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"notification_id" uuid NOT NULL,
	"channel" "notification_channel" NOT NULL,
	"target_address" text NOT NULL,
	"status" "delivery_status" DEFAULT 'queued'::"delivery_status" NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"workflow_attempt" integer DEFAULT 0 NOT NULL,
	"idempotency_key" text NOT NULL CONSTRAINT "notification_deliveries_idempotency_unique" UNIQUE,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_deliveries_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "notification_deliveries_channel_unique" UNIQUE("notification_id","channel"),
	CONSTRAINT "notification_deliveries_external_channel" CHECK ("channel" <> 'in_app'),
	CONSTRAINT "notification_deliveries_attempts_nonnegative" CHECK ("attempts" >= 0),
	CONSTRAINT "notification_deliveries_workflow_attempt_nonnegative" CHECK ("workflow_attempt" >= 0)
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"user_id" text,
	"topic" text,
	"channel" "notification_channel",
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_pk" PRIMARY KEY("user_id","topic","channel")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"alert_event_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"topic" text NOT NULL,
	"severity" "alert_severity" NOT NULL,
	"params_json" jsonb NOT NULL,
	"resource_type" text,
	"resource_id" text,
	"read_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "notifications_user_event_unique" UNIQUE("user_id","alert_event_id")
);
--> statement-breakpoint
CREATE INDEX "alert_events_pending_idx" ON "alert_events" ("status","updated_at") WHERE "status" in ('pending', 'fanning_out');--> statement-breakpoint
CREATE INDEX "alert_events_created_idx" ON "alert_events" ("created_at");--> statement-breakpoint
CREATE INDEX "notification_deliveries_pending_idx" ON "notification_deliveries" ("status","updated_at") WHERE "status" in ('queued', 'sending');--> statement-breakpoint
CREATE INDEX "notifications_inbox_idx" ON "notifications" ("user_id","archived_at","created_at");--> statement-breakpoint
CREATE INDEX "notifications_created_idx" ON "notifications" ("created_at");--> statement-breakpoint
ALTER TABLE "alert_events" ADD CONSTRAINT "alert_events_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_events" ADD CONSTRAINT "alert_events_actor_user_id_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "auth"."user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_notification_fk" FOREIGN KEY ("workspace_id","notification_id") REFERENCES "notifications"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_alert_event_fk" FOREIGN KEY ("workspace_id","alert_event_id") REFERENCES "alert_events"("workspace_id","id") ON DELETE CASCADE;