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
      E'[\u0060\u00a8\u00af\u00b4\u00b7-\u00b8\u02b0-\u034e\u0350-\u0357\u035d-\u0362\u0374-\u0375\u037a\u0384-\u0385\u0483-\u0487\u0559\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4-\u05c5\u05c7\u064b-\u0652\u0657-\u0658\u06df-\u06e0\u06e5-\u06e6\u06ea-\u06ec\u0730-\u074a\u07a6-\u07b0\u07eb-\u07f5\u0818-\u0819\u0898-\u089f\u08c9-\u08d2\u08e3-\u08fe\u093c\u094d\u0951-\u0954\u0971\u09bc\u09cd\u0a3c\u0a4d\u0abc\u0acd\u0afd-\u0aff\u0b3c\u0b4d\u0b55\u0bcd\u0c3c\u0c4d\u0cbc\u0ccd\u0d3b-\u0d3c\u0d4d\u0dca\u0e3a\u0e47-\u0e4c\u0e4e\u0eba\u0ec8-\u0ecc\u0f18-\u0f19\u0f35\u0f37\u0f39\u0f3e-\u0f3f\u0f82-\u0f84\u0f86-\u0f87\u0fc6\u1037\u1039-\u103a\u1063-\u1064\u1069-\u106d\u1087-\u108d\u108f\u109a-\u109b\u135d-\u135f\u1714-\u1715\u1734\u17c9-\u17d3\u17dd\u1939-\u193b\u1a60\u1a75-\u1a7c\u1a7f\u1ab0-\u1abe\u1ac1-\u1acb\u1acf-\u1add\u1ae0-\u1aeb\u1b34\u1b44\u1b6b-\u1b73\u1baa-\u1bab\u1be6\u1bf2-\u1bf3\u1c36-\u1c37\u1c78-\u1c7d\u1cd0-\u1ce8\u1ced\u1cf4\u1cf7-\u1cf9\u1d2c-\u1d6a\u1d9b-\u1dbe\u1dc4-\u1dcf\u1df5-\u1dff\u1fbd\u1fbf-\u1fc1\u1fcd-\u1fcf\u1fdd-\u1fdf\u1fed-\u1fef\u1ffd-\u1ffe\u2cef-\u2cf1\u2e2f\u302a-\u302f\u3099-\u309c\u30fc\ua66f\ua67c-\ua67d\ua67f\ua69c-\ua69d\ua6f0-\ua6f1\ua700-\ua721\ua788-\ua78a\ua7f1\ua7f8-\ua7f9\ua806\ua82c\ua8c4\ua8e0-\ua8f1\ua92b-\ua92e\ua953\ua9b3\ua9c0\ua9e5\uaa7b-\uaa7d\uaabf-\uaac2\uaaf6\uab5b-\uab5f\uab69-\uab6b\uabec-\uabed\ufb1e\ufe20-\ufe2f\uff3e\uff40\uff70\uff9e-\uff9f\uffe3\U000102e0\U00010780-\U00010785\U00010787-\U000107b0\U000107b2-\U000107ba\U00010a38-\U00010a3a\U00010a3f\U00010ae5-\U00010ae6\U00010d22-\U00010d27\U00010d4e\U00010d69-\U00010d6d\U00010efa\U00010efd-\U00010eff\U00010f46-\U00010f50\U00010f82-\U00010f85\U00011046\U00011070\U000110b9-\U000110ba\U00011133-\U00011134\U00011173\U000111c0\U000111ca-\U000111cc\U00011235-\U00011236\U000112e9-\U000112ea\U0001133b-\U0001133c\U0001134d\U00011366-\U0001136c\U00011370-\U00011374\U000113ce-\U000113d0\U000113d2-\U000113d3\U000113e1-\U000113e2\U00011442\U00011446\U000114c2-\U000114c3\U000115bf-\U000115c0\U0001163f\U000116b6-\U000116b7\U0001172b\U00011839-\U0001183a\U0001193d-\U0001193e\U00011943\U000119e0\U00011a34\U00011a47\U00011a99\U00011c3f\U00011d42\U00011d44-\U00011d45\U00011d97\U00011dd9\U00011f41-\U00011f42\U00011f5a\U00013447-\U00013455\U0001612f\U00016af0-\U00016af4\U00016b30-\U00016b36\U00016d6b-\U00016d6c\U00016f8f-\U00016f9f\U00016ff0-\U00016ff1\U0001aff0-\U0001aff3\U0001aff5-\U0001affb\U0001affd-\U0001affe\U0001cf00-\U0001cf2d\U0001cf30-\U0001cf46\U0001d167-\U0001d169\U0001d16d-\U0001d172\U0001d17b-\U0001d182\U0001d185-\U0001d18b\U0001d1aa-\U0001d1ad\U0001e030-\U0001e06d\U0001e130-\U0001e136\U0001e2ae\U0001e2ec-\U0001e2ef\U0001e5ee-\U0001e5ef\U0001e8d0-\U0001e8d6\U0001e944-\U0001e946\U0001e948-\U0001e94a\u005e]',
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
      E'[\u0060\u00a8\u00af\u00b4\u00b7-\u00b8\u02b0-\u034e\u0350-\u0357\u035d-\u0362\u0374-\u0375\u037a\u0384-\u0385\u0483-\u0487\u0559\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4-\u05c5\u05c7\u064b-\u0652\u0657-\u0658\u06df-\u06e0\u06e5-\u06e6\u06ea-\u06ec\u0730-\u074a\u07a6-\u07b0\u07eb-\u07f5\u0818-\u0819\u0898-\u089f\u08c9-\u08d2\u08e3-\u08fe\u093c\u094d\u0951-\u0954\u0971\u09bc\u09cd\u0a3c\u0a4d\u0abc\u0acd\u0afd-\u0aff\u0b3c\u0b4d\u0b55\u0bcd\u0c3c\u0c4d\u0cbc\u0ccd\u0d3b-\u0d3c\u0d4d\u0dca\u0e3a\u0e47-\u0e4c\u0e4e\u0eba\u0ec8-\u0ecc\u0f18-\u0f19\u0f35\u0f37\u0f39\u0f3e-\u0f3f\u0f82-\u0f84\u0f86-\u0f87\u0fc6\u1037\u1039-\u103a\u1063-\u1064\u1069-\u106d\u1087-\u108d\u108f\u109a-\u109b\u135d-\u135f\u1714-\u1715\u1734\u17c9-\u17d3\u17dd\u1939-\u193b\u1a60\u1a75-\u1a7c\u1a7f\u1ab0-\u1abe\u1ac1-\u1acb\u1acf-\u1add\u1ae0-\u1aeb\u1b34\u1b44\u1b6b-\u1b73\u1baa-\u1bab\u1be6\u1bf2-\u1bf3\u1c36-\u1c37\u1c78-\u1c7d\u1cd0-\u1ce8\u1ced\u1cf4\u1cf7-\u1cf9\u1d2c-\u1d6a\u1d9b-\u1dbe\u1dc4-\u1dcf\u1df5-\u1dff\u1fbd\u1fbf-\u1fc1\u1fcd-\u1fcf\u1fdd-\u1fdf\u1fed-\u1fef\u1ffd-\u1ffe\u2cef-\u2cf1\u2e2f\u302a-\u302f\u3099-\u309c\u30fc\ua66f\ua67c-\ua67d\ua67f\ua69c-\ua69d\ua6f0-\ua6f1\ua700-\ua721\ua788-\ua78a\ua7f1\ua7f8-\ua7f9\ua806\ua82c\ua8c4\ua8e0-\ua8f1\ua92b-\ua92e\ua953\ua9b3\ua9c0\ua9e5\uaa7b-\uaa7d\uaabf-\uaac2\uaaf6\uab5b-\uab5f\uab69-\uab6b\uabec-\uabed\ufb1e\ufe20-\ufe2f\uff3e\uff40\uff70\uff9e-\uff9f\uffe3\U000102e0\U00010780-\U00010785\U00010787-\U000107b0\U000107b2-\U000107ba\U00010a38-\U00010a3a\U00010a3f\U00010ae5-\U00010ae6\U00010d22-\U00010d27\U00010d4e\U00010d69-\U00010d6d\U00010efa\U00010efd-\U00010eff\U00010f46-\U00010f50\U00010f82-\U00010f85\U00011046\U00011070\U000110b9-\U000110ba\U00011133-\U00011134\U00011173\U000111c0\U000111ca-\U000111cc\U00011235-\U00011236\U000112e9-\U000112ea\U0001133b-\U0001133c\U0001134d\U00011366-\U0001136c\U00011370-\U00011374\U000113ce-\U000113d0\U000113d2-\U000113d3\U000113e1-\U000113e2\U00011442\U00011446\U000114c2-\U000114c3\U000115bf-\U000115c0\U0001163f\U000116b6-\U000116b7\U0001172b\U00011839-\U0001183a\U0001193d-\U0001193e\U00011943\U000119e0\U00011a34\U00011a47\U00011a99\U00011c3f\U00011d42\U00011d44-\U00011d45\U00011d97\U00011dd9\U00011f41-\U00011f42\U00011f5a\U00013447-\U00013455\U0001612f\U00016af0-\U00016af4\U00016b30-\U00016b36\U00016d6b-\U00016d6c\U00016f8f-\U00016f9f\U00016ff0-\U00016ff1\U0001aff0-\U0001aff3\U0001aff5-\U0001affb\U0001affd-\U0001affe\U0001cf00-\U0001cf2d\U0001cf30-\U0001cf46\U0001d167-\U0001d169\U0001d16d-\U0001d172\U0001d17b-\U0001d182\U0001d185-\U0001d18b\U0001d1aa-\U0001d1ad\U0001e030-\U0001e06d\U0001e130-\U0001e136\U0001e2ae\U0001e2ec-\U0001e2ef\U0001e5ee-\U0001e5ef\U0001e8d0-\U0001e8d6\U0001e944-\U0001e946\U0001e948-\U0001e94a\u005e]',
      '',
      'g'
    )
  ),
  E' \t\n\r\f\v'
)
WHERE "search_text" IS NULL;
