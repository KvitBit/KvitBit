CREATE TABLE "import_attempts" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"handle" uuid NOT NULL UNIQUE,
	"request_id" uuid UNIQUE,
	"predecessor" uuid,
	"fingerprint" text NOT NULL,
	"selection_digest" text NOT NULL,
	"grants" jsonb NOT NULL,
	"provider" text NOT NULL,
	"channel" text NOT NULL,
	"state" text NOT NULL,
	"parser_rejections" integer DEFAULT 0 NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"lease" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"report" jsonb,
	"failure" jsonb,
	CONSTRAINT "import_attempts_workspace_id_id_unique" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
CREATE TABLE "import_effects" (
	"workspace_id" uuid,
	"identity" text,
	"attempt" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_effects_pkey" PRIMARY KEY("workspace_id","identity")
);
--> statement-breakpoint
CREATE TABLE "import_events" (
	"workspace_id" uuid NOT NULL,
	"attempt" uuid,
	"sequence" integer,
	"event" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_events_pkey" PRIMARY KEY("attempt","sequence")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "import_active" ON "import_attempts" ("workspace_id","fingerprint") WHERE state in ('running','unresolved');--> statement-breakpoint
CREATE INDEX "import_owner" ON "import_attempts" ("workspace_id","user_id","fingerprint");--> statement-breakpoint
CREATE INDEX "import_expiry" ON "import_attempts" ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "import_commit" ON "import_effects" ("attempt","sequence");--> statement-breakpoint
ALTER TABLE "import_effects" ADD CONSTRAINT "import_effects_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "import_events" ADD CONSTRAINT "import_events_GFpUmGJP3Bsa_fkey" FOREIGN KEY ("workspace_id","attempt") REFERENCES "import_attempts"("workspace_id","id") ON DELETE CASCADE;
--> statement-breakpoint
-- No table grants for support. Lookup accepts only trusted request or attempt
-- references and never returns application matching material or source data.
CREATE FUNCTION public.import_diagnostics(ref uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  evidence jsonb;
BEGIN
  SELECT CASE WHEN a.state = 'prepared' THEN jsonb_build_object(
    'schemaVersion', 1, 'preparationId', a.id, 'state', a.state, 'updatedAt', a.updated_at
  ) ELSE jsonb_build_object(
    'schemaVersion', 1, 'parserVersion', 1, 'attemptId', a.id,
    'requestId', a.request_id, 'predecessor', a.predecessor,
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
  WHERE (a.id=ref OR a.request_id=ref)
    AND a.updated_at>now()-interval '30 days';
  RAISE LOG 'import_diagnostics operator=% attempt=% preparation=%', session_user, evidence->>'attemptId', evidence->>'preparationId';
  RETURN evidence;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.import_diagnostics(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Retain pre-cutover claims even after the core request TTL. Sequence zero
-- reserves an unlinked tombstone, never a proof for a new attempt.
INSERT INTO import_effects(workspace_id, identity, attempt, sequence, created_at)
SELECT workspace_id, encode(sha256(convert_to(request_key, 'UTF8')), 'hex'), gen_random_uuid(), 0, created_at
FROM request_log WHERE workspace_id IS NOT NULL AND request_key LIKE 'import:%'
ON CONFLICT (workspace_id, identity) DO NOTHING;
