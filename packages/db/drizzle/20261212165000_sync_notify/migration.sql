CREATE OR REPLACE FUNCTION "public"."sync_record_change"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
  sync_collection text := TG_ARGV[0];
  entity_table text := TG_ARGV[1];
  removed_column text := TG_ARGV[3];
  changed jsonb;
  ws uuid;
  entity uuid;
  first_seqs jsonb;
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
  PERFORM 1 FROM "public"."workspaces" WHERE "id" = ws;
  IF NOT FOUND THEN
    RETURN NULL; -- the Workspace is being deleted; its log goes with it
  END IF;
  -- The first seq this transaction took per Workspace, in one transaction-local setting (it
  -- reverts on rollback; unset reads as NULL or ''). Entries at or above it are this
  -- transaction's own, since it holds the watermark lock: one entry per entity per transaction.
  first_seqs := coalesce(nullif(current_setting('kvitbit.sync_first_seqs', true), ''), '{}')::jsonb;
  first_seq := (first_seqs ->> ws::text)::bigint;
  IF first_seq IS NULL THEN
    INSERT INTO "public"."sync_watermarks" ("workspace_id", "seq") VALUES (ws, 0)
      ON CONFLICT ("workspace_id") DO NOTHING;
    PERFORM 1 FROM "public"."sync_watermarks" WHERE "workspace_id" = ws FOR NO KEY UPDATE;
  ELSIF EXISTS (
    SELECT 1 FROM "public"."sync_changes"
    WHERE "workspace_id" = ws AND "collection" = sync_collection AND "seq" >= first_seq
      AND "entity_id" = entity
  ) THEN
    RETURN NULL;
  END IF;
  -- Read after the lock: every transaction that committed an earlier seq is visible now.
  EXECUTE format(
    'SELECT "revision", %s FROM "public".%I WHERE "workspace_id" = $1 AND "id" = $2',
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
  UPDATE "public"."sync_watermarks" SET "seq" = "seq" + 1 WHERE "workspace_id" = ws
    RETURNING "seq" INTO next_seq;
  IF first_seq IS NULL THEN
    PERFORM set_config(
      'kvitbit.sync_first_seqs',
      jsonb_set(first_seqs, ARRAY[ws::text], to_jsonb(next_seq))::text,
      true
    );
  END IF;
  INSERT INTO "public"."sync_changes"
    ("workspace_id", "seq", "collection", "entity_id", "op", "revision")
    VALUES (ws, next_seq, sync_collection, entity, change_op, entity_revision);
  -- Identical channel and payload pairs fold into one wake-up per workspace at commit.
  PERFORM pg_notify('kvitbit_sync', ws::text);
  RETURN NULL;
END
$$;
