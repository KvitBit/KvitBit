CREATE TABLE "mcp_resource_events" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mcp_resource_events_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"user_id" text,
	"uri" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_sessions" (
	"id" text PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"grant_id" text NOT NULL,
	"protocol_version" text NOT NULL,
	"stream_generation" bigint DEFAULT 0 NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_sessions_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "mcp_sessions_stream_generation_nonnegative" CHECK ("stream_generation" >= 0)
);
--> statement-breakpoint
CREATE TABLE "mcp_subscriptions" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"session_id" text NOT NULL,
	"uri" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_subscriptions_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "mcp_subscriptions_session_uri_unique" UNIQUE("workspace_id","session_id","uri")
);
--> statement-breakpoint
CREATE TABLE "personal_webhooks" (
	"id" uuid PRIMARY KEY,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"secret_ciphertext" text NOT NULL,
	"previous_secret_ciphertext" text,
	"previous_secret_expires_at" timestamp with time zone,
	"workspace_filter_ids" uuid[],
	"topics" text[] NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_delivered_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_webhooks_https" CHECK ("url" like 'https://%'),
	CONSTRAINT "personal_webhooks_previous_secret_pair" CHECK (("previous_secret_ciphertext" is null) = ("previous_secret_expires_at" is null))
);
--> statement-breakpoint
CREATE TABLE "workspace_webhook_deliveries" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"webhook_id" uuid NOT NULL,
	"alert_event_id" uuid,
	"event_id" text NOT NULL,
	"topic" text NOT NULL,
	"status" text NOT NULL,
	"http_status" integer,
	"attempt" integer DEFAULT 1 NOT NULL,
	"duration_ms" integer,
	"payload_json" jsonb NOT NULL,
	"error" text,
	"redelivered_from_id" uuid,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_webhook_deliveries_workspace_id_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "workspace_webhook_deliveries_status" CHECK ("status" in ('delivered', 'failed', 'rejected')),
	CONSTRAINT "workspace_webhook_deliveries_attempt_positive" CHECK ("attempt" >= 1),
	CONSTRAINT "workspace_webhook_deliveries_duration_nonnegative" CHECK ("duration_ms" is null or "duration_ms" >= 0)
);
--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD COLUMN "previous_secret_ciphertext" text;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD COLUMN "previous_secret_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sync_watermarks" ADD COLUMN "mcp_purged_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "mcp_resource_events_workspace_seq_idx" ON "mcp_resource_events" ("workspace_id","seq");--> statement-breakpoint
CREATE INDEX "mcp_resource_events_created_idx" ON "mcp_resource_events" ("created_at");--> statement-breakpoint
CREATE INDEX "mcp_sessions_expires_idx" ON "mcp_sessions" ("expires_at");--> statement-breakpoint
CREATE INDEX "mcp_sessions_grant_idx" ON "mcp_sessions" ("workspace_id","grant_id");--> statement-breakpoint
CREATE INDEX "mcp_subscriptions_workspace_uri_idx" ON "mcp_subscriptions" ("workspace_id","uri");--> statement-breakpoint
CREATE INDEX "personal_webhooks_user_idx" ON "personal_webhooks" ("user_id");--> statement-breakpoint
CREATE INDEX "workspace_webhook_deliveries_webhook_created_idx" ON "workspace_webhook_deliveries" ("workspace_id","webhook_id","created_at");--> statement-breakpoint
CREATE INDEX "workspace_webhook_deliveries_created_idx" ON "workspace_webhook_deliveries" ("created_at");--> statement-breakpoint
ALTER TABLE "mcp_resource_events" ADD CONSTRAINT "mcp_resource_events_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_sessions" ADD CONSTRAINT "mcp_sessions_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_sessions" ADD CONSTRAINT "mcp_sessions_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_subscriptions" ADD CONSTRAINT "mcp_subscriptions_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_subscriptions" ADD CONSTRAINT "mcp_subscriptions_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "mcp_sessions"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "personal_webhooks" ADD CONSTRAINT "personal_webhooks_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_webhook_deliveries" ADD CONSTRAINT "workspace_webhook_deliveries_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_webhook_deliveries" ADD CONSTRAINT "workspace_webhook_deliveries_webhook_fk" FOREIGN KEY ("workspace_id","webhook_id") REFERENCES "workspace_webhooks"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_webhooks" ADD CONSTRAINT "workspace_webhooks_previous_secret_pair" CHECK (("previous_secret_ciphertext" is null) = ("previous_secret_expires_at" is null));
--> statement-breakpoint
-- Hand-written below (drizzle snapshots do not track functions or triggers); ADR-0016 MCP
-- resource invalidation log. Writes only when the Workspace has at least one active
-- `mcp_subscriptions` row, coalesced per (workspace, user, uri) within a transaction, and wakes
-- `SyncBroadcaster` via `kvitbit_sync` without opening a second LISTEN connection.
CREATE FUNCTION "public"."mcp_emit_resource_event"(
  ws uuid,
  target_user text,
  resource_uri text
) RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
  emitted jsonb;
  dedupe_key text;
BEGIN
  IF ws IS NULL OR resource_uri IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "public"."workspaces" WHERE "id" = ws) THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "public"."mcp_subscriptions" WHERE "workspace_id" = ws) THEN
    RETURN;
  END IF;
  emitted := coalesce(nullif(current_setting('kvitbit.mcp_emitted', true), ''), '{}')::jsonb;
  dedupe_key := ws::text || '|' || coalesce(target_user, '') || '|' || resource_uri;
  IF emitted ? dedupe_key THEN
    RETURN;
  END IF;
  -- Serialize sequence allocation with sync_record_change / sync_bump_view on the Workspace
  -- watermark row so mcp_resource_events.seq strictly matches commit order per Workspace.
  INSERT INTO "public"."sync_watermarks" ("workspace_id", "seq") VALUES (ws, 0)
    ON CONFLICT ("workspace_id") DO NOTHING;
  PERFORM 1 FROM "public"."sync_watermarks" WHERE "workspace_id" = ws FOR NO KEY UPDATE;
  INSERT INTO "public"."mcp_resource_events" ("workspace_id", "user_id", "uri")
    VALUES (ws, target_user, resource_uri);
  PERFORM pg_notify('kvitbit_sync', ws::text);
  PERFORM set_config(
    'kvitbit.mcp_emitted',
    jsonb_set(emitted, ARRAY[dedupe_key], 'true'::jsonb)::text,
    true
  );
END
$$;
--> statement-breakpoint
CREATE FUNCTION "public"."mcp_record_sync_change"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."collection" = 'documents' THEN
    PERFORM "public"."mcp_emit_resource_event"(NEW."workspace_id", NULL, 'kvitbit://documents');
    PERFORM "public"."mcp_emit_resource_event"(NEW."workspace_id", NULL, 'kvitbit://documents/' || NEW."entity_id"::text);
  ELSIF NEW."collection" = 'contacts' THEN
    PERFORM "public"."mcp_emit_resource_event"(NEW."workspace_id", NULL, 'kvitbit://contacts');
    PERFORM "public"."mcp_emit_resource_event"(NEW."workspace_id", NULL, 'kvitbit://contacts/' || NEW."entity_id"::text);
  ELSIF NEW."collection" = 'expenses' THEN
    PERFORM "public"."mcp_emit_resource_event"(NEW."workspace_id", NULL, 'kvitbit://expenses');
    PERFORM "public"."mcp_emit_resource_event"(NEW."workspace_id", NULL, 'kvitbit://expenses/' || NEW."entity_id"::text);
  ELSIF NEW."collection" = 'priceListItems' THEN
    PERFORM "public"."mcp_emit_resource_event"(NEW."workspace_id", NULL, 'kvitbit://price-list');
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION "public"."mcp_record_table_event"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
  ws_col text := TG_ARGV[0];
  resource_uri text := TG_ARGV[1];
  user_col text := TG_ARGV[2];
  changed jsonb;
  ws uuid;
  target_user text := NULL;
BEGIN
  IF TG_OP = 'DELETE' THEN
    changed := to_jsonb(OLD);
  ELSE
    changed := to_jsonb(NEW);
  END IF;
  ws := (changed ->> ws_col)::uuid;
  IF user_col <> '' THEN
    target_user := changed ->> user_col;
  END IF;
  PERFORM "public"."mcp_emit_resource_event"(ws, target_user, resource_uri);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "mcp_sync_resource_event" AFTER INSERT ON "public"."sync_changes"
  FOR EACH ROW EXECUTE FUNCTION "public"."mcp_record_sync_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mcp_resource_event" AFTER INSERT OR UPDATE OR DELETE ON "public"."workspaces"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."mcp_record_table_event"('id', 'kvitbit://workspace', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mcp_resource_event" AFTER INSERT OR UPDATE OR DELETE ON "public"."issuing_entities"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."mcp_record_table_event"('workspace_id', 'kvitbit://workspace', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mcp_resource_event" AFTER INSERT OR UPDATE OR DELETE ON "public"."tax_regime_periods"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."mcp_record_table_event"('workspace_id', 'kvitbit://workspace', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mcp_resource_event" AFTER INSERT OR UPDATE OR DELETE ON "public"."bank_accounts"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."mcp_record_table_event"('workspace_id', 'kvitbit://workspace', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mcp_resource_event" AFTER INSERT OR UPDATE OR DELETE ON "public"."numbering_series"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."mcp_record_table_event"('workspace_id', 'kvitbit://workspace', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mcp_resource_event" AFTER INSERT OR UPDATE OR DELETE ON "public"."templates"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."mcp_record_table_event"('workspace_id', 'kvitbit://templates', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mcp_resource_event" AFTER INSERT OR UPDATE OR DELETE ON "public"."template_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."mcp_record_table_event"('workspace_id', 'kvitbit://templates', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mcp_resource_event" AFTER INSERT OR UPDATE OR DELETE ON "public"."schedules"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."mcp_record_table_event"('workspace_id', 'kvitbit://templates', '');
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mcp_resource_event" AFTER INSERT OR UPDATE OR DELETE ON "public"."notifications"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."mcp_record_table_event"('workspace_id', 'kvitbit://notifications', 'user_id');
