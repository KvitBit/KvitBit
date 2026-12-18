CREATE TYPE "bank_mail_inbound_outcome" AS ENUM('matched', 'unmatched', 'duplicate', 'ignored_non_payment', 'forwarding_confirmation', 'unparseable', 'auth_rejected', 'feed_disabled');--> statement-breakpoint
CREATE TYPE "bank_movement_direction" AS ENUM('in', 'out');--> statement-breakpoint
CREATE TYPE "bank_movement_review_reason" AS ENUM('unmatched', 'ambiguous_match', 'currency_mismatch', 'target_not_payable', 'possible_duplicate', 'manual_reopen', 'ambiguous_vs_in_description');--> statement-breakpoint
CREATE TYPE "bank_movement_status" AS ENUM('unmatched', 'partially_matched', 'matched', 'ignored');--> statement-breakpoint
CREATE TYPE "bank_provider" AS ENUM('fio', 'airbank', 'csas', 'csob', 'kb', 'rb', 'moneta');--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE 'BankMailFeed' BEFORE 'ShareLink';--> statement-breakpoint
ALTER TYPE "entity_kind" ADD VALUE 'BankMovement' BEFORE 'ShareLink';--> statement-breakpoint
ALTER TYPE "system_job" ADD VALUE 'BankMailFeed';--> statement-breakpoint
CREATE TABLE "bank_mail_feeds" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"token_hash" text NOT NULL,
	"token_epoch" integer DEFAULT 1 NOT NULL,
	"allow_forwarded" boolean DEFAULT false NOT NULL,
	"allowed_senders" text[] DEFAULT '{}'::text[] NOT NULL,
	"last_received_at" timestamp with time zone,
	"last_outcome" "bank_mail_inbound_outcome",
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_mail_feeds_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "bank_mail_feeds_token_epoch_positive" CHECK ("token_epoch" >= 1)
);
--> statement-breakpoint
CREATE TABLE "bank_mail_inbound_logs" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"from_address" text NOT NULL,
	"subject" text NOT NULL,
	"outcome" "bank_mail_inbound_outcome" NOT NULL,
	"bank_provider" "bank_provider",
	"auth_passed" boolean NOT NULL,
	"auth_detail" text,
	"error_code" text,
	"preview" text,
	"forwarding_confirmation" jsonb,
	"movement_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_mail_inbound_logs_workspace_id_id_unique" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "bank_movements" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"bank_provider" "bank_provider" NOT NULL,
	"direction" "bank_movement_direction" NOT NULL,
	"amount" numeric(18,2) NOT NULL,
	"currency" char(3) NOT NULL,
	"allocated_amount" numeric DEFAULT '0' NOT NULL,
	"ignored_amount" numeric DEFAULT '0' NOT NULL,
	"booked_on" date NOT NULL,
	"variable_symbol" text,
	"constant_symbol" text,
	"specific_symbol" text,
	"counterparty_account" text,
	"counterparty_name" text,
	"message" text,
	"provider_ref" text,
	"fingerprint" text NOT NULL,
	"status" "bank_movement_status" DEFAULT 'unmatched'::"bank_movement_status" NOT NULL,
	"review_reason" "bank_movement_review_reason",
	"ignore_reason" text,
	"inbound_log_id" uuid,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_movements_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "bank_movements_amount_positive" CHECK ("amount" > 0),
	CONSTRAINT "bank_movements_allocated_nonnegative" CHECK ("allocated_amount" >= 0),
	CONSTRAINT "bank_movements_ignored_nonnegative" CHECK ("ignored_amount" >= 0),
	CONSTRAINT "bank_movements_allocated_within_amount" CHECK ("allocated_amount" + "ignored_amount" <= "amount"),
	CONSTRAINT "bank_movements_currency_format" CHECK ("currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "bank_movement_id" uuid;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "variable_symbol" text;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_mail_feeds_account_unique" ON "bank_mail_feeds" ("workspace_id","bank_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_mail_feeds_token_hash_unique" ON "bank_mail_feeds" ("token_hash");--> statement-breakpoint
CREATE INDEX "bank_mail_inbound_logs_account_received_idx" ON "bank_mail_inbound_logs" ("workspace_id","bank_account_id","received_at","id");--> statement-breakpoint
CREATE INDEX "bank_mail_inbound_logs_received_idx" ON "bank_mail_inbound_logs" ("received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_movements_fingerprint_unique" ON "bank_movements" ("workspace_id","bank_account_id","fingerprint");--> statement-breakpoint
CREATE INDEX "bank_movements_workspace_status_booked_idx" ON "bank_movements" ("workspace_id","status","booked_on","id");--> statement-breakpoint
CREATE INDEX "bank_movements_workspace_account_booked_idx" ON "bank_movements" ("workspace_id","bank_account_id","booked_on","id");--> statement-breakpoint
CREATE INDEX "documents_workspace_variable_symbol_idx" ON "documents" ("workspace_id","variable_symbol") WHERE "variable_symbol" is not null and "status" = 'issued';--> statement-breakpoint
CREATE INDEX "payments_bank_movement_idx" ON "payments" ("bank_movement_id");--> statement-breakpoint
CREATE INDEX "expenses_workspace_variable_symbol_idx" ON "expenses" ("workspace_id","variable_symbol") WHERE "variable_symbol" is not null and "removed_at" is null;--> statement-breakpoint
ALTER TABLE "bank_mail_feeds" ADD CONSTRAINT "bank_mail_feeds_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bank_mail_feeds" ADD CONSTRAINT "bank_mail_feeds_bank_account_fk" FOREIGN KEY ("workspace_id","bank_account_id") REFERENCES "bank_accounts"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bank_mail_inbound_logs" ADD CONSTRAINT "bank_mail_inbound_logs_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bank_mail_inbound_logs" ADD CONSTRAINT "bank_mail_inbound_logs_bank_account_fk" FOREIGN KEY ("workspace_id","bank_account_id") REFERENCES "bank_accounts"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bank_movements" ADD CONSTRAINT "bank_movements_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bank_movements" ADD CONSTRAINT "bank_movements_bank_account_fk" FOREIGN KEY ("workspace_id","bank_account_id") REFERENCES "bank_accounts"("workspace_id","id");--> statement-breakpoint
ALTER TABLE "bank_movements" ADD CONSTRAINT "bank_movements_inbound_log_fk" FOREIGN KEY ("workspace_id","inbound_log_id") REFERENCES "bank_mail_inbound_logs"("workspace_id","id") ON DELETE SET NULL ("inbound_log_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_bank_movement_fk" FOREIGN KEY ("workspace_id","bank_movement_id") REFERENCES "bank_movements"("workspace_id","id");--> statement-breakpoint
-- kvitbit:contract-after=1a9c0f446602eb669fd3ae38807105e661688451 reason=widen sync_changes_collection check constraint to include bankMovements
ALTER TABLE "sync_changes" DROP CONSTRAINT "sync_changes_collection", ADD CONSTRAINT "sync_changes_collection" CHECK ("collection" in ('contacts', 'priceListItems', 'expenses', 'documents', 'bankMovements'));--> statement-breakpoint
-- Hand-written below (drizzle snapshots do not track triggers); rule S8 + ADR-0015.
CREATE CONSTRAINT TRIGGER "sync_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."bank_movements"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_change"('bankMovements', 'bank_movements', 'id', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change_bank_movement" AFTER INSERT OR UPDATE OR DELETE ON "public"."payments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_change"('bankMovements', 'bank_movements', 'bank_movement_id', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."bank_mail_feeds"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."bank_mail_inbound_logs"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
