-- Workspace webhooks, address books, and contacts backend settings back cached snapshot views
-- (ADR-0014). Writes invalidate the Workspace view_seq without leaking row contents.
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."workspace_webhooks"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_view_change" AFTER INSERT OR UPDATE OR DELETE ON "public"."address_books"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_view_change"();
--> statement-breakpoint
CREATE FUNCTION "public"."sync_record_workspace_backend_view_change"() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
DECLARE
  touched jsonb;
BEGIN
  IF NEW."contacts_backend" IS NOT DISTINCT FROM OLD."contacts_backend"
     AND NEW."address_book_id" IS NOT DISTINCT FROM OLD."address_book_id" THEN
    RETURN NULL;
  END IF;
  touched := coalesce(nullif(current_setting('kvitbit.sync_view_workspaces', true), ''), '{}')::jsonb;
  IF touched ? NEW."id"::text THEN
    RETURN NULL;
  END IF;
  PERFORM "public"."sync_bump_view"(NEW."id");
  PERFORM set_config(
    'kvitbit.sync_view_workspaces',
    jsonb_set(touched, ARRAY[NEW."id"::text], 'true'::jsonb)::text,
    true
  );
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "sync_workspace_backend_view_change" AFTER UPDATE ON "public"."workspaces"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "public"."sync_record_workspace_backend_view_change"();
