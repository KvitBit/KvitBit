CREATE TABLE "sync_changes" (
	"workspace_id" uuid,
	"seq" bigint,
	"collection" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"op" text NOT NULL,
	"revision" integer NOT NULL,
	CONSTRAINT "sync_changes_pkey" PRIMARY KEY("workspace_id","seq"),
	CONSTRAINT "sync_changes_op" CHECK ("op" in ('upsert', 'delete')),
	CONSTRAINT "sync_changes_collection" CHECK ("collection" in ('contacts', 'priceListItems', 'expenses', 'documents'))
);
--> statement-breakpoint
CREATE TABLE "sync_watermarks" (
	"workspace_id" uuid PRIMARY KEY,
	"seq" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "sync_changes_collection_seq_idx" ON "sync_changes" ("workspace_id","collection","seq");--> statement-breakpoint
ALTER TABLE "sync_changes" ADD CONSTRAINT "sync_changes_watermark_fk" FOREIGN KEY ("workspace_id") REFERENCES "sync_watermarks"("workspace_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sync_watermarks" ADD CONSTRAINT "sync_watermarks_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
-- Hand-written below (drizzle snapshots do not track functions or triggers); rule S8 in
-- docs/design/core-ports.md. Deferred constraint triggers fire at COMMIT, so the entry reflects
-- the entity's final state and the watermark row lock is the transaction's last lock: seq order
-- equals commit order. TG_ARGV: collection, entity table, entity-id column of the triggering
-- table, soft-delete column of the entity table ('' when none).
CREATE FUNCTION "sync_record_change"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sync_collection text := TG_ARGV[0];
  entity_table text := TG_ARGV[1];
  removed_column text := TG_ARGV[3];
  changed jsonb;
  ws uuid;
  entity uuid;
  first_seq_name text;
  first_seq bigint;
  entity_revision integer;
  entity_removed boolean;
  change_op text;
  next_seq bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    changed := to_jsonb(OLD);
  ELSE
    changed := to_jsonb(NEW);
  END IF;
  ws := (changed ->> 'workspace_id')::uuid;
  entity := (changed ->> TG_ARGV[2])::uuid;
  IF entity IS NULL THEN
    RETURN NULL; -- a payment of the other target kind
  END IF;
  PERFORM 1 FROM "workspaces" WHERE "id" = ws;
  IF NOT FOUND THEN
    RETURN NULL; -- the Workspace is being deleted; its log goes with it
  END IF;
  -- Entries at or above the first seq this transaction took are its own (it holds the
  -- watermark lock), so one entry per entity per transaction. A transaction-local setting
  -- reverts on rollback; an unset placeholder reads as ''.
  first_seq_name := 'kvitbit.sync_s0_' || replace(ws::text, '-', '');
  first_seq := nullif(current_setting(first_seq_name, true), '')::bigint;
  IF first_seq IS NOT NULL AND EXISTS (
    SELECT 1 FROM "sync_changes"
    WHERE "workspace_id" = ws AND "collection" = sync_collection AND "seq" >= first_seq
      AND "entity_id" = entity
  ) THEN
    RETURN NULL;
  END IF;
  EXECUTE format(
    'SELECT "revision", %s FROM %I WHERE "workspace_id" = $1 AND "id" = $2',
    CASE WHEN removed_column <> '' THEN format('%I IS NOT NULL', removed_column) ELSE 'false' END,
    entity_table
  ) INTO entity_revision, entity_removed USING ws, entity;
  IF entity_revision IS NOT NULL THEN
    change_op := CASE WHEN entity_removed THEN 'delete' ELSE 'upsert' END;
  ELSIF TG_OP = 'DELETE' AND TG_TABLE_NAME = entity_table THEN
    change_op := 'delete';
    entity_revision := (changed ->> 'revision')::integer;
  ELSE
    RETURN NULL; -- a child write or an earlier event of an entity deleted since
  END IF;
  INSERT INTO "sync_watermarks" AS w ("workspace_id", "seq") VALUES (ws, 1)
    ON CONFLICT ("workspace_id") DO UPDATE SET "seq" = w."seq" + 1
    RETURNING w."seq" INTO next_seq;
  IF first_seq IS NULL THEN
    PERFORM set_config(first_seq_name, next_seq::text, true);
  END IF;
  INSERT INTO "sync_changes" ("workspace_id", "seq", "collection", "entity_id", "op", "revision")
    VALUES (ws, next_seq, sync_collection, entity, change_op, entity_revision);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change" AFTER INSERT OR UPDATE OR DELETE ON "contacts"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('contacts', 'contacts', 'id', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change" AFTER INSERT OR UPDATE OR DELETE ON "contact_preferred_series"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('contacts', 'contacts', 'contact_id', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change" AFTER INSERT OR UPDATE OR DELETE ON "price_list_items"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('priceListItems', 'price_list_items', 'id', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change" AFTER INSERT OR UPDATE OR DELETE ON "expenses"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('expenses', 'expenses', 'id', 'removed_at');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change" AFTER INSERT OR UPDATE OR DELETE ON "attachments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('expenses', 'expenses', 'expense_id', 'removed_at');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change_expense" AFTER INSERT OR UPDATE OR DELETE ON "payments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('expenses', 'expenses', 'expense_id', 'removed_at');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change" AFTER INSERT OR UPDATE OR DELETE ON "documents"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('documents', 'documents', 'id', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change" AFTER INSERT OR UPDATE OR DELETE ON "document_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('documents', 'documents', 'document_id', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change_from" AFTER INSERT OR UPDATE OR DELETE ON "document_relations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('documents', 'documents', 'from_document_id', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change_to" AFTER INSERT OR UPDATE OR DELETE ON "document_relations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('documents', 'documents', 'to_document_id', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_change_document" AFTER INSERT OR UPDATE OR DELETE ON "payments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "sync_record_change"('documents', 'documents', 'document_id', '');
