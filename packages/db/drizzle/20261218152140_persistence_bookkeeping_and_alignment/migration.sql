CREATE TABLE "contact_sync_state" (
	"workspace_id" uuid,
	"contact_id" uuid,
	"remote_href" text NOT NULL,
	"remote_etag" text,
	"particulars_at" timestamp with time zone,
	"remote_missing_at" timestamp with time zone,
	"cached_name" text,
	"cached_street" text,
	"cached_city" text,
	"cached_postal_code" text,
	"cached_country" text,
	"cached_phone" text,
	"cached_note" text,
	"cached_search_text" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_sync_state_pkey" PRIMARY KEY("workspace_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "address_book_health_states" (
	"workspace_id" uuid,
	"address_book_id" uuid,
	"health" "address_book_health" DEFAULT 'healthy'::"address_book_health" NOT NULL,
	"outage_id" text,
	"unstable_since" timestamp with time zone,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"probe_attempt" integer DEFAULT 0 NOT NULL,
	"last_probe_at" timestamp with time zone,
	"next_probe_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "address_book_health_states_pkey" PRIMARY KEY("workspace_id","address_book_id")
);
--> statement-breakpoint
CREATE TABLE "workspace_contacts_backend" (
	"workspace_id" uuid PRIMARY KEY,
	"contacts_backend" "contacts_backend" DEFAULT 'builtin'::"contacts_backend" NOT NULL,
	"address_book_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_contacts_backend_byo_has_book" CHECK (("contacts_backend" = 'byo') = ("address_book_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "workspace_default_bank_accounts" (
	"workspace_id" uuid,
	"currency" char(3),
	"bank_account_id" uuid NOT NULL,
	CONSTRAINT "workspace_default_bank_accounts_pkey" PRIMARY KEY("workspace_id","currency")
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "search_text" text;--> statement-breakpoint
ALTER TABLE "price_list_items" ADD COLUMN "search_text" text;--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "attempted_provider" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "variable_symbol_normalized" text;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "search_text" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "variable_symbol_normalized" text;--> statement-breakpoint
ALTER TABLE "request_log" ADD COLUMN "status" text DEFAULT 'completed' NOT NULL;--> statement-breakpoint
ALTER TABLE "request_log" ADD COLUMN "claim_txid" bigint;--> statement-breakpoint
CREATE INDEX "contacts_workspace_search_text_idx" ON "contacts" ("workspace_id","search_text");--> statement-breakpoint
CREATE INDEX "price_list_items_workspace_search_text_idx" ON "price_list_items" ("workspace_id","search_text");--> statement-breakpoint
CREATE INDEX "documents_workspace_vs_normalized_idx" ON "documents" ("workspace_id","variable_symbol_normalized") WHERE "variable_symbol_normalized" is not null;--> statement-breakpoint
CREATE INDEX "documents_workspace_search_text_idx" ON "documents" ("workspace_id","search_text");--> statement-breakpoint
CREATE INDEX "expenses_workspace_vs_normalized_idx" ON "expenses" ("workspace_id","variable_symbol_normalized") WHERE "variable_symbol_normalized" is not null and "removed_at" is null;--> statement-breakpoint
CREATE INDEX "address_book_health_states_next_probe_at_idx" ON "address_book_health_states" ("next_probe_at");--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_one_active_owner" ON "memberships" ("workspace_id") WHERE "role" = 'owner' and "removed_at" is null;--> statement-breakpoint
ALTER TABLE "contact_sync_state" ADD CONSTRAINT "contact_sync_state_contact_fk" FOREIGN KEY ("workspace_id","contact_id") REFERENCES "contacts"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "address_book_health_states" ADD CONSTRAINT "address_book_health_states_book_fk" FOREIGN KEY ("workspace_id","address_book_id") REFERENCES "address_books"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_contacts_backend" ADD CONSTRAINT "workspace_contacts_backend_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_contacts_backend" ADD CONSTRAINT "workspace_contacts_backend_book_fk" FOREIGN KEY ("workspace_id","address_book_id") REFERENCES "address_books"("workspace_id","id");--> statement-breakpoint
ALTER TABLE "workspace_default_bank_accounts" ADD CONSTRAINT "workspace_default_bank_accounts_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_default_bank_accounts" ADD CONSTRAINT "workspace_default_bank_accounts_account_fk" FOREIGN KEY ("workspace_id","bank_account_id") REFERENCES "bank_accounts"("workspace_id","id");--> statement-breakpoint
ALTER TABLE "request_log" ADD CONSTRAINT "request_log_status_values" CHECK ("status" in ('pending', 'completed'));--> statement-breakpoint
ALTER TABLE "bank_accounts" ADD CONSTRAINT "bank_accounts_iban_not_null" CHECK ("iban" is not null) NOT VALID;--> statement-breakpoint
-- Defer FK check to commit so number allocation and document insert can be ordered cleanly.
ALTER TABLE "number_reservations" ALTER CONSTRAINT "number_reservations_document_fk" DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
-- Soft-deleted memberships must not trigger view invalidations for workspaces a user left.
CREATE OR REPLACE FUNCTION "public"."sync_record_user_profile_view_change"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
  ws uuid;
  touched jsonb;
BEGIN
  IF NEW."name" IS NOT DISTINCT FROM OLD."name"
     AND NEW."email" IS NOT DISTINCT FROM OLD."email" THEN
    RETURN NULL;
  END IF;
  touched := coalesce(nullif(current_setting('kvitbit.sync_view_workspaces', true), ''), '{}')::jsonb;
  FOR ws IN
    SELECT "workspace_id" FROM "public"."memberships"
    WHERE "user_id" = NEW."id" AND "removed_at" IS NULL ORDER BY "workspace_id"
  LOOP
    IF NOT (touched ? ws::text) THEN
      PERFORM "public"."sync_bump_view"(ws);
      touched := jsonb_set(touched, ARRAY[ws::text], 'true'::jsonb);
    END IF;
  END LOOP;
  PERFORM set_config('kvitbit.sync_view_workspaces', touched::text, true);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public"."sync_record_user_preference_view_change"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
  target_user_id text;
  ws uuid;
  touched jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_user_id := OLD."user_id";
  ELSE
    target_user_id := NEW."user_id";
  END IF;
  touched := coalesce(nullif(current_setting('kvitbit.sync_view_workspaces', true), ''), '{}')::jsonb;
  FOR ws IN
    SELECT "workspace_id" FROM "public"."memberships"
    WHERE "user_id" = target_user_id AND "removed_at" IS NULL ORDER BY "workspace_id"
  LOOP
    IF NOT (touched ? ws::text) THEN
      PERFORM "public"."sync_bump_view"(ws);
      touched := jsonb_set(touched, ARRAY[ws::text], 'true'::jsonb);
    END IF;
  END LOOP;
  PERFORM set_config('kvitbit.sync_view_workspaces', touched::text, true);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."contact_sync_state"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_change"('contacts', 'contacts', 'contact_id', '');--> statement-breakpoint
-- Backfill operational bookkeeping tables from existing aggregate columns.
INSERT INTO "address_book_health_states" (
  "workspace_id", "address_book_id", "health", "outage_id", "unstable_since",
  "consecutive_failures", "probe_attempt", "last_probe_at", "next_probe_at", "updated_at"
)
SELECT
  "workspace_id", "id", "health", "outage_id", "unstable_since",
  "consecutive_failures", "probe_attempt", "last_probe_at", "next_probe_at", "updated_at"
FROM "address_books"
ON CONFLICT ("workspace_id", "address_book_id") DO NOTHING;--> statement-breakpoint
INSERT INTO "contact_sync_state" (
  "workspace_id", "contact_id", "remote_href", "remote_etag", "particulars_at",
  "remote_missing_at", "updated_at"
)
SELECT
  "workspace_id", "id", "remote_href", "remote_etag", "particulars_at",
  "remote_missing_at", "updated_at"
FROM "contacts"
WHERE "remote_uid" IS NOT NULL AND "remote_href" IS NOT NULL
ON CONFLICT ("workspace_id", "contact_id") DO NOTHING;--> statement-breakpoint
INSERT INTO "workspace_contacts_backend" (
  "workspace_id", "contacts_backend", "address_book_id", "updated_at"
)
SELECT "id", "contacts_backend", "address_book_id", "updated_at"
FROM "workspaces"
ON CONFLICT ("workspace_id") DO NOTHING;--> statement-breakpoint
INSERT INTO "workspace_default_bank_accounts" ("workspace_id", "currency", "bank_account_id")
SELECT "workspace_id", "currency", "id"
FROM "bank_accounts"
WHERE "is_default" = true AND "archived_at" IS NULL
ON CONFLICT ("workspace_id", "currency") DO NOTHING;--> statement-breakpoint
-- Backfill L-07 supplier_country from linked contacts where not yet snapshotted.
UPDATE "expenses" AS e
SET "supplier_country" = c."country"
FROM "contacts" AS c
WHERE e."workspace_id" = c."workspace_id"
  AND e."contact_id" = c."id"
  AND e."supplier_country" IS NULL;--> statement-breakpoint
-- Backfill indexed variable symbol normalized and search text columns.
UPDATE "documents"
SET "variable_symbol_normalized" = nullif(ltrim(regexp_replace("variable_symbol", '[^0-9]', '', 'g'), '0'), '')
WHERE "variable_symbol" IS NOT NULL AND "variable_symbol_normalized" IS NULL;--> statement-breakpoint
UPDATE "documents"
SET "search_text" = lower(coalesce("number", '') || E'\n' || coalesce("contact_snapshot" ->> 'name', ''))
WHERE "search_text" IS NULL;--> statement-breakpoint
UPDATE "expenses"
SET "variable_symbol_normalized" = nullif(
  ltrim(regexp_replace(coalesce("variable_symbol", "supplier_document_number"), '[^0-9]', '', 'g'), '0'),
  ''
)
WHERE "removed_at" IS NULL
  AND coalesce("variable_symbol", "supplier_document_number") IS NOT NULL
  AND "variable_symbol_normalized" IS NULL;--> statement-breakpoint
UPDATE "contacts"
SET "search_text" = btrim(
  lower(
    regexp_replace(
      normalize(
        coalesce("name", '') || E'\n' ||
        coalesce("ico", '') || E'\n' ||
        coalesce("dic", '') || E'\n' ||
        coalesce(array_to_string("billing_emails", E'\n'), ''),
        NFD
      ),
      E'[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]',
      '',
      'g'
    )
  ),
  E' \t\n\r\f\v'
)
WHERE "search_text" IS NULL;--> statement-breakpoint
UPDATE "price_list_items"
SET "search_text" = btrim(
  lower(
    regexp_replace(
      normalize(
        coalesce("name", '') || E'\n' || coalesce("description", ''),
        NFD
      ),
      E'[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]',
      '',
      'g'
    )
  ),
  E' \t\n\r\f\v'
)
WHERE "search_text" IS NULL;
