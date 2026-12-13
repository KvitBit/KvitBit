ALTER TABLE "sync_watermarks" ADD COLUMN "view_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Feed writes advance the projection version as part of the same transaction. The payload
-- remains the Workspace id only, so listeners can invalidate without seeing row content.
CREATE FUNCTION "public"."sync_bump_view"(ws uuid) RETURNS void LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
  IF ws IS NULL OR NOT EXISTS (SELECT 1 FROM "public"."workspaces" WHERE "id" = ws) THEN
    RETURN;
  END IF;
  INSERT INTO "public"."sync_watermarks" ("workspace_id", "seq", "view_seq")
    VALUES (ws, 0, 1)
    ON CONFLICT ("workspace_id") DO UPDATE SET "view_seq" = "sync_watermarks"."view_seq" + 1;
  PERFORM pg_notify('kvitbit_sync', ws::text);
END
$$;
--> statement-breakpoint
CREATE FUNCTION "public"."sync_record_view_change"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
  changed jsonb;
  ws uuid;
  touched jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    changed := to_jsonb(OLD);
  ELSE
    changed := to_jsonb(NEW);
  END IF;
  ws := (changed ->> 'workspace_id')::uuid;
  touched := coalesce(nullif(current_setting('kvitbit.sync_view_workspaces', true), ''), '{}')::jsonb;
  IF ws IS NULL OR touched ? ws::text THEN
    RETURN NULL;
  END IF;
  PERFORM "public"."sync_bump_view"(ws);
  PERFORM set_config(
    'kvitbit.sync_view_workspaces',
    jsonb_set(touched, ARRAY[ws::text], 'true'::jsonb)::text,
    true
  );
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- A member row exposes the current profile name and email on the team screen. Changes invalidate
-- each current Workspace containing the user, without copying profile fields into the signal.
CREATE FUNCTION "public"."sync_record_user_profile_view_change"() RETURNS trigger LANGUAGE plpgsql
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
    WHERE "user_id" = NEW."id" ORDER BY "workspace_id"
  LOOP
    IF NOT (touched ? ws::text) THEN
      PERFORM "public"."sync_bump_view"(ws);
      touched := jsonb_set(touched, ARRAY[ws::text], 'true'::jsonb);
    END IF;
  END LOOP;
  PERFORM set_config('kvitbit.sync_view_workspaces', touched::text, true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- Personal notification preferences are inherited by each current Workspace when no override
-- exists. A preference change invalidates those views without disclosing its topic or channel.
CREATE FUNCTION "public"."sync_record_user_preference_view_change"() RETURNS trigger LANGUAGE plpgsql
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
    WHERE "user_id" = target_user_id ORDER BY "workspace_id"
  LOOP
    IF NOT (touched ? ws::text) THEN
      PERFORM "public"."sync_bump_view"(ws);
      touched := jsonb_set(touched, ARRAY[ws::text], 'true'::jsonb);
    END IF;
  END LOOP;
  PERFORM set_config('kvitbit.sync_view_workspaces', touched::text, true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- sync_changes is written only by the deferred entity trigger, after the feed watermark lock.
CREATE TRIGGER "sync_view_change" AFTER INSERT ON "public"."sync_changes"
  FOR EACH ROW EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."templates"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."template_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."schedules"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."schedule_runs"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."audit_entries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."memberships"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."invitations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."notifications"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."workspace_notification_preferences"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."deliveries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."share_view_events"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_user_profile_view_change" AFTER UPDATE ON "auth"."user"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_user_profile_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_user_preference_view_change"
  AFTER INSERT OR UPDATE OR DELETE ON "public"."notification_preferences"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_user_preference_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_user_settings_view_change"
  AFTER INSERT OR UPDATE OR DELETE ON "public"."notification_settings"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_user_preference_view_change"();
