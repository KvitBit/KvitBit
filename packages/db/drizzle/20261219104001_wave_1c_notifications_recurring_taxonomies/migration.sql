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
	AND ("paused_reason" IS NOT NULL OR "paused_error" IS NOT NULL);--> statement-breakpoint
-- ADR-0013 expand triggers: keep typed columns in sync with legacy writers during rolling deploy.
CREATE OR REPLACE FUNCTION "public"."mark_schedules_pause_reason_json_explicit"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
	PERFORM set_config('kvitbit.schedules_pause_json_explicit', '1', true);
	RETURN NEW;
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."sync_schedules_pause_reason_json"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
	pause_json_explicit boolean := false;
BEGIN
	IF TG_OP = 'UPDATE' THEN
		pause_json_explicit := coalesce(current_setting('kvitbit.schedules_pause_json_explicit', true), '') = '1';
		IF pause_json_explicit THEN
			PERFORM set_config('kvitbit.schedules_pause_json_explicit', '', true);
			RETURN NEW;
		END IF;
	END IF;

	IF NEW."paused_at" IS NULL THEN
		IF TG_OP = 'UPDATE' AND NEW."pause_reason_json" IS NOT NULL THEN
			NEW."pause_reason_json" := NULL;
		END IF;
		RETURN NEW;
	END IF;

	IF (TG_OP = 'INSERT' AND NEW."pause_reason_json" IS NULL)
		OR (
			TG_OP = 'UPDATE'
			AND (
				NEW."paused_at" IS DISTINCT FROM OLD."paused_at"
				OR NEW."paused_reason" IS DISTINCT FROM OLD."paused_reason"
				OR NEW."paused_error" IS DISTINCT FROM OLD."paused_error"
			)
		)
	THEN
		NEW."pause_reason_json" := CASE
			WHEN NEW."paused_reason" IS NOT NULL THEN jsonb_build_object('_tag', 'Issue', 'code', NEW."paused_reason")
			WHEN NEW."paused_error" = 'address_book_damaged' THEN jsonb_build_object('_tag', 'AddressBookDamaged')
			WHEN NEW."paused_error" = 'address_book_card_missing' THEN jsonb_build_object('_tag', 'AddressBookCardMissing')
			WHEN NEW."paused_error" LIKE 'NotFound:%' THEN jsonb_build_object('_tag', 'NotFound', 'entity', substring(NEW."paused_error" from 10))
			WHEN NEW."paused_error" LIKE 'Forbidden:%' THEN jsonb_build_object('_tag', 'Forbidden', 'action', substring(NEW."paused_error" from 11))
			WHEN NEW."paused_error" LIKE 'Conflict:%' THEN jsonb_build_object('_tag', 'Conflict', 'reason', substring(NEW."paused_error" from 10))
			ELSE NULL
		END;
	END IF;
	RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "schedules_01_mark_pause_reason_json_explicit"
	BEFORE UPDATE OF "pause_reason_json" ON "public"."schedules"
	FOR EACH ROW
	EXECUTE FUNCTION "public"."mark_schedules_pause_reason_json_explicit"();--> statement-breakpoint
CREATE TRIGGER "schedules_02_sync_pause_reason_json"
	BEFORE INSERT OR UPDATE ON "public"."schedules"
	FOR EACH ROW
	EXECUTE FUNCTION "public"."sync_schedules_pause_reason_json"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."sync_notification_deliveries_status"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
	IF NEW."delivery_status"::text = NEW."status"::text THEN
		RETURN NEW;
	END IF;
	IF TG_OP = 'INSERT' THEN
		IF NEW."delivery_status" = 'queued'::"public"."notification_delivery_status"
			AND NEW."status" <> 'queued'::"public"."delivery_status"
		THEN
			NEW."delivery_status" := NEW."status"::text::"public"."notification_delivery_status";
		ELSIF NEW."status" = 'queued'::"public"."delivery_status"
			AND NEW."delivery_status" <> 'queued'::"public"."notification_delivery_status"
		THEN
			NEW."status" := NEW."delivery_status"::text::"public"."delivery_status";
		ELSE
			NEW."delivery_status" := NEW."status"::text::"public"."notification_delivery_status";
		END IF;
		RETURN NEW;
	END IF;
	IF NEW."status" IS DISTINCT FROM OLD."status"
		AND NEW."delivery_status" IS NOT DISTINCT FROM OLD."delivery_status"
	THEN
		NEW."delivery_status" := NEW."status"::text::"public"."notification_delivery_status";
	ELSIF NEW."delivery_status" IS DISTINCT FROM OLD."delivery_status"
		AND NEW."status" IS NOT DISTINCT FROM OLD."status"
	THEN
		NEW."status" := NEW."delivery_status"::text::"public"."delivery_status";
	ELSE
		NEW."delivery_status" := NEW."status"::text::"public"."notification_delivery_status";
	END IF;
	RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER "notification_deliveries_sync_status"
	BEFORE INSERT OR UPDATE ON "public"."notification_deliveries"
	FOR EACH ROW
	EXECUTE FUNCTION "public"."sync_notification_deliveries_status"();
