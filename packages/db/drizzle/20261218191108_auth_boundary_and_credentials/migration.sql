ALTER TYPE "system_job" ADD VALUE 'AddressBookHealth';--> statement-breakpoint
CREATE TABLE "auth_ceremonies" (
	"id" text PRIMARY KEY,
	"kind" text NOT NULL,
	"payload" text DEFAULT '' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auth_ceremonies_kind_values" CHECK ("kind" in ('cli_auth', 'oauth_mobile', 'oauth_consent'))
);
--> statement-breakpoint
CREATE TABLE "mcp_workspace_grants" (
	"id" text PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"access" "access_mode" NOT NULL,
	"scopes" text[] NOT NULL,
	"wire_scopes" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "mcp_workspace_grants_scopes_nonempty" CHECK (cardinality("scopes") > 0)
);
--> statement-breakpoint
CREATE TABLE "rate_limit_events" (
	"scope" text,
	"bucket" text,
	"count" integer NOT NULL,
	"window_start_ms" bigint NOT NULL,
	CONSTRAINT "rate_limit_events_pkey" PRIMARY KEY("scope","bucket"),
	CONSTRAINT "rate_limit_events_scope_values" CHECK ("scope" in ('email', 'edge')),
	CONSTRAINT "rate_limit_events_count_nonnegative" CHECK ("count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "workspace_api_keys" (
	"id" text PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"access" "access_mode" NOT NULL,
	"scopes" text[] NOT NULL,
	"created_by" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	CONSTRAINT "workspace_api_keys_scopes_nonempty" CHECK (cardinality("scopes") > 0)
);
--> statement-breakpoint
CREATE INDEX "oauth_access_token_reference_id_idx" ON "auth"."oauth_access_token" ("reference_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_reference_id_idx" ON "auth"."oauth_refresh_token" ("reference_id");--> statement-breakpoint
CREATE INDEX "auth_ceremonies_kind_expires_at_idx" ON "auth_ceremonies" ("kind","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_workspace_grants_workspace_id_id_unique" ON "mcp_workspace_grants" ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_workspace_grants_client_user_workspace_unique" ON "mcp_workspace_grants" ("client_id","user_id","workspace_id");--> statement-breakpoint
CREATE INDEX "mcp_workspace_grants_workspace_user_idx" ON "mcp_workspace_grants" ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "rate_limit_events_window_idx" ON "rate_limit_events" ("scope","window_start_ms");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_api_keys_key_hash_unique" ON "workspace_api_keys" ("key_hash");--> statement-breakpoint
CREATE INDEX "workspace_api_keys_workspace_created_by_idx" ON "workspace_api_keys" ("workspace_id","created_by");--> statement-breakpoint
ALTER TABLE "mcp_workspace_grants" ADD CONSTRAINT "mcp_workspace_grants_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_workspace_grants" ADD CONSTRAINT "mcp_workspace_grants_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_workspace_grants" ADD CONSTRAINT "mcp_workspace_grants_client_id_oauth_client_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "auth"."oauth_client"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_api_keys" ADD CONSTRAINT "workspace_api_keys_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_api_keys" ADD CONSTRAINT "workspace_api_keys_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."user"("id") ON DELETE CASCADE;--> statement-breakpoint
INSERT INTO "workspace_api_keys" (
	"id",
	"workspace_id",
	"name",
	"prefix",
	"key_hash",
	"access",
	"scopes",
	"created_by",
	"enabled",
	"created_at",
	"updated_at",
	"last_used_at",
	"expires_at"
)
SELECT
	k."id",
	k."workspace_id",
	coalesce(k."name", ''),
	coalesce(k."start", 'kvb_' || k."id"),
	k."key",
	k."access",
	k."scopes",
	k."created_by",
	k."enabled",
	k."created_at",
	k."updated_at",
	k."last_request",
	k."expires_at"
FROM "auth"."apikey" k
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "mcp_workspace_grants" (
	"id",
	"workspace_id",
	"user_id",
	"client_id",
	"access",
	"scopes",
	"wire_scopes",
	"created_at",
	"updated_at",
	"last_used_at"
)
SELECT
	c."id",
	c."workspace_id",
	c."user_id",
	c."client_id",
	c."access",
	c."granted_scopes",
	c."scopes",
	coalesce(c."created_at", now()),
	coalesce(c."updated_at", coalesce(c."created_at", now())),
	c."last_used_at"
FROM "auth"."oauth_consent" c
WHERE c."workspace_id" IS NOT NULL
	AND c."user_id" IS NOT NULL
	AND c."access" IS NOT NULL
	AND c."granted_scopes" IS NOT NULL
	AND cardinality(c."granted_scopes") > 0
ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "auth"."oauth_consent"
SET "reference_id" = "id"
WHERE "workspace_id" IS NOT NULL
	AND "reference_id" IS NULL;--> statement-breakpoint
UPDATE "auth"."oauth_access_token"
SET "reference_id" = "consent_id"
WHERE "reference_id" IS NULL
	AND "consent_id" IS NOT NULL;--> statement-breakpoint
UPDATE "auth"."oauth_refresh_token"
SET "reference_id" = "consent_id"
WHERE "reference_id" IS NULL
	AND "consent_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_confirmations" ADD CONSTRAINT "mcp_confirmations_grant_fk" FOREIGN KEY ("workspace_id","grant_id") REFERENCES "mcp_workspace_grants"("workspace_id","id") ON DELETE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "mcp_confirmations" VALIDATE CONSTRAINT "mcp_confirmations_grant_fk";