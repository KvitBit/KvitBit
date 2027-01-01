CREATE TABLE "import_session_files" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"format" text NOT NULL,
	"contents" text NOT NULL,
	"problem" text,
	"sealed" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_session_items" (
	"workspace_id" uuid NOT NULL,
	"session_id" uuid,
	"key" text,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"file_id" uuid NOT NULL,
	"parent" text,
	"external_id" text NOT NULL,
	"outcome" text NOT NULL,
	"label" jsonb,
	"edits" jsonb,
	"decision" jsonb,
	"issue" jsonb,
	"record_id" uuid,
	"alias_id" uuid,
	"attempt" uuid,
	"operation" text,
	"identity" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_session_items_pkey" PRIMARY KEY("session_id","key"),
	CONSTRAINT "import_session_items_outcome_values" CHECK ("outcome" in ('pending','saving','added','matched','already_recorded','skipped','held','not_imported'))
);
--> statement-breakpoint
CREATE TABLE "import_sessions" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"request_key" text NOT NULL,
	"input_digest" text NOT NULL,
	"provider" text NOT NULL,
	"channel" text NOT NULL,
	"locale" text NOT NULL,
	"include" jsonb NOT NULL,
	"grants" jsonb NOT NULL,
	"state" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"wake" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	CONSTRAINT "import_sessions_workspace_id_unique" UNIQUE("workspace_id","id"),
	CONSTRAINT "import_sessions_request_key" UNIQUE("workspace_id","user_id","request_key"),
	CONSTRAINT "import_sessions_state_values" CHECK ("state" in ('running','checking','review','paused','abandoning','completed','abandoned','expired')),
	CONSTRAINT "import_sessions_closed_state" CHECK (("closed_at" is not null) = ("state" in ('completed','abandoned','expired')))
);
--> statement-breakpoint
ALTER TABLE "import_attempts" ADD COLUMN "session_id" uuid;--> statement-breakpoint
ALTER TABLE "import_effects" ADD COLUMN "record_id" uuid;--> statement-breakpoint
CREATE INDEX "import_attempts_session" ON "import_attempts" ("session_id") WHERE "session_id" is not null;--> statement-breakpoint
CREATE INDEX "import_session_files_session" ON "import_session_files" ("session_id","position");--> statement-breakpoint
CREATE INDEX "import_session_items_order" ON "import_session_items" ("session_id","position");--> statement-breakpoint
CREATE INDEX "import_sessions_state" ON "import_sessions" ("state","active_at");--> statement-breakpoint
CREATE INDEX "import_sessions_closed" ON "import_sessions" ("closed_at");--> statement-breakpoint
ALTER TABLE "import_session_files" ADD CONSTRAINT "import_session_files_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "import_sessions"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "import_session_items" ADD CONSTRAINT "import_session_items_session_fk" FOREIGN KEY ("workspace_id","session_id") REFERENCES "import_sessions"("workspace_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "import_sessions" ADD CONSTRAINT "import_sessions_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "import_sessions" ADD CONSTRAINT "import_sessions_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."user"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- An import session's reference resolves to its latest run. The rest is unchanged:
-- no table grants, and no matching material or source data in the result.
CREATE OR REPLACE FUNCTION public.import_diagnostics(ref uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  evidence jsonb;
BEGIN
  SELECT CASE WHEN a.state = 'prepared' THEN jsonb_build_object(
    'schemaVersion', 1, 'preparationId', a.id, 'state', a.state, 'updatedAt', a.updated_at
  ) ELSE jsonb_build_object(
    'schemaVersion', 1, 'parserVersion', 1, 'attemptId', a.id,
    'requestId', a.request_id, 'predecessor', a.predecessor, 'sessionId', a.session_id,
    'parserRejections', a.parser_rejections, 'provider', a.provider, 'channel', a.channel, 'updatedAt', a.updated_at,
    'state', CASE WHEN a.state = 'running' AND a.lease <= clock_timestamp()
      THEN 'unresolved' ELSE a.state END,
    'phase', a.failure->>'phase', 'retryAfterSeconds', a.failure->'retryAfterSeconds',
    'failureClass', a.failure->>'failureClass', 'reason', a.failure->>'reason',
    'steps', (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'ordinal', e.event->'ordinal', 'kind', e.event->'kind',
      'operation', e.event->'operation', 'effect', e.event->'effect',
      'disposition', e.event->'disposition', 'reason', e.event->'reason',
      'generated', e.event->'generated', 'mutation', e.event ? 'key', 'proved', w.sequence IS NOT NULL, 'at', e.created_at
    )) ORDER BY e.sequence)
    FROM public.import_events e LEFT JOIN public.import_effects w
      ON (w.workspace_id,w.attempt,w.sequence)=(e.workspace_id,e.attempt,e.sequence)
    WHERE e.workspace_id=a.workspace_id AND e.attempt=a.id)
  ) END INTO evidence
  FROM public.import_attempts a
  WHERE (a.id=ref OR a.request_id=ref OR a.session_id=ref)
    AND a.updated_at>now()-interval '30 days'
  ORDER BY a.created_at DESC, a.id DESC LIMIT 1;
  RAISE LOG 'import_diagnostics operator=% attempt=% preparation=%', session_user, evidence->>'attemptId', evidence->>'preparationId';
  RETURN evidence;
END
$$;
