CREATE TYPE "push_platform" AS ENUM('android_fcm', 'ios_apns', 'web_push');--> statement-breakpoint
ALTER TYPE "notification_channel" ADD VALUE 'push';--> statement-breakpoint
CREATE TABLE "push_devices" (
	"id" uuid PRIMARY KEY,
	"user_id" text NOT NULL,
	"platform" "push_platform" NOT NULL,
	"token_ciphertext" text NOT NULL,
	"token_hash" text NOT NULL,
	"device_label" text NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_devices_user_token_unique" UNIQUE("user_id","token_hash")
);
--> statement-breakpoint
ALTER TABLE "notification_deliveries" DROP CONSTRAINT "notification_deliveries_channel_unique";--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_channel_unique" UNIQUE("notification_id","channel","target_address");--> statement-breakpoint
CREATE INDEX "push_devices_active_user_idx" ON "push_devices" ("user_id") WHERE "revoked_at" is null;--> statement-breakpoint
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;