CREATE TYPE "notification_delivery_status" AS ENUM('queued', 'sending', 'sent', 'failed', 'skipped', 'deferred');--> statement-breakpoint
CREATE TYPE "personal_channel" AS ENUM('in_app', 'email', 'push', 'webhook');--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE IF NOT EXISTS 'TaxProfile';--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE IF NOT EXISTS 'Notification';--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE IF NOT EXISTS 'PushDevice';--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE IF NOT EXISTS 'Webhook';--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE IF NOT EXISTS 'AddressBook';--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE IF NOT EXISTS 'Delivery';--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE IF NOT EXISTS 'CliAuthSession';--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE IF NOT EXISTS 'OAuthConsent';--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "target_email" text;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "target_device_id" uuid;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "target_personal_webhook_id" uuid;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD COLUMN "delivery_status" "notification_delivery_status" DEFAULT 'queued'::"notification_delivery_status" NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "in_app_visible" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "digested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "pause_reason_json" jsonb;--> statement-breakpoint
ALTER TABLE "system_notices" ADD COLUMN "bodies" jsonb;--> statement-breakpoint
CREATE INDEX "notifications_inbox_visible_idx" ON "notifications" ("user_id","created_at","id") WHERE "in_app_visible" = true and "archived_at" is null;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_typed_target_consistent" CHECK (("target_email" is null and "target_device_id" is null and "target_personal_webhook_id" is null) or ("target_email" is not null and "target_device_id" is null and "target_personal_webhook_id" is null and "channel" = 'email') or ("target_email" is null and "target_device_id" is not null and "target_personal_webhook_id" is null and "channel" = 'push') or ("target_email" is null and "target_device_id" is null and "target_personal_webhook_id" is not null and "channel" = 'webhook'));--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_pause_json_needs_paused_at" CHECK ("paused_at" is not null or "pause_reason_json" is null);--> statement-breakpoint
UPDATE "expenses" AS e
SET "supplier_country" = c."country"
FROM "contacts" AS c
WHERE e."workspace_id" = c."workspace_id"
	AND e."contact_id" = c."id"
	AND e."supplier_country" IS NULL
	AND c."country" IS NOT NULL;--> statement-breakpoint
UPDATE "notification_deliveries"
SET "delivery_status" = "status"::text::"notification_delivery_status"
WHERE "delivery_status"::text <> "status"::text;--> statement-breakpoint
UPDATE "notifications" AS n
SET "digested_at" = coalesce(d."sent_at", d."created_at")
FROM "notification_deliveries" AS d
WHERE d."notification_id" = n."id"
	AND d."channel" = 'email'
	AND d."target_address" = 'digest'
	AND n."digested_at" IS NULL;--> statement-breakpoint
UPDATE "notification_deliveries"
SET "target_email" = "target_address"
WHERE "channel" = 'email'
	AND "target_address" <> 'digest'
	AND "target_email" IS NULL;--> statement-breakpoint
UPDATE "notification_deliveries"
SET "target_device_id" = "target_address"::uuid
WHERE "channel" = 'push'
	AND "target_device_id" IS NULL
	AND "target_address" ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';--> statement-breakpoint
UPDATE "notification_deliveries"
SET "target_personal_webhook_id" = "target_address"::uuid
WHERE "channel" = 'webhook'
	AND "target_personal_webhook_id" IS NULL
	AND "target_address" ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';--> statement-breakpoint
UPDATE "system_notices"
SET "bodies" = jsonb_build_object('cs', "body_cs", 'en', "body_en")
WHERE "bodies" IS NULL;--> statement-breakpoint
UPDATE "schedules"
SET "pause_reason_json" = CASE
	WHEN "paused_reason" IS NOT NULL THEN jsonb_build_object('_tag', 'Issue', 'code', "paused_reason")
	WHEN "paused_error" = 'address_book_damaged' THEN jsonb_build_object('_tag', 'AddressBookDamaged')
	WHEN "paused_error" = 'address_book_card_missing' THEN jsonb_build_object('_tag', 'AddressBookCardMissing')
	WHEN "paused_error" LIKE 'NotFound:%' THEN jsonb_build_object('_tag', 'NotFound', 'entity', substring("paused_error" from 10))
	WHEN "paused_error" LIKE 'Forbidden:%' THEN jsonb_build_object('_tag', 'Forbidden', 'action', substring("paused_error" from 11))
	WHEN "paused_error" LIKE 'Conflict:%' THEN jsonb_build_object('_tag', 'Conflict', 'reason', substring("paused_error" from 10))
	ELSE NULL
END
WHERE "paused_at" IS NOT NULL
	AND "pause_reason_json" IS NULL
	AND ("paused_reason" IS NOT NULL OR "paused_error" IS NOT NULL);
