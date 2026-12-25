-- Flush any deferred constraint triggers (e.g. sync_change from prior migration backfills) before ALTER TABLE.
SET CONSTRAINTS ALL IMMEDIATE;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "reminder_armed_due_on" date;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "last_edited_at" timestamp with time zone;--> statement-breakpoint
-- Backfill operational last_edited_at off audit_entries (SF-06).
UPDATE "documents" AS d
SET "last_edited_at" = a."last_at"
FROM (
  SELECT "workspace_id", "subject_id", max("at") AS "last_at"
  FROM "audit_entries"
  WHERE "subject_entity" = 'Document' AND "action" = 'document.edit'
  GROUP BY "workspace_id", "subject_id"
) AS a
WHERE d."workspace_id" = a."workspace_id"
  AND d."id"::text = a."subject_id"
  AND d."last_edited_at" IS NULL;--> statement-breakpoint
-- Backfill operational reminder_epoch and reminder_armed_due_on off deliveries (SF-06, D16).
UPDATE "documents" AS d
SET "reminder_epoch" = a."max_arm"
FROM (
  SELECT "workspace_id", "document_id", max("sequence") AS "max_arm"
  FROM "deliveries"
  WHERE "arms" = true
  GROUP BY "workspace_id", "document_id"
) AS a
WHERE d."workspace_id" = a."workspace_id"
  AND d."id" = a."document_id"
  AND d."reminder_epoch" < a."max_arm";--> statement-breakpoint
UPDATE "documents" AS d
SET "reminder_armed_due_on" = s."due_on"
FROM (
  SELECT DISTINCT ON ("workspace_id", "document_id")
    "workspace_id",
    "document_id",
    "due_on"
  FROM "deliveries"
  WHERE "purpose" = 'document' AND "due_on" IS NOT NULL
  ORDER BY "workspace_id", "document_id", "sequence" DESC
) AS s
WHERE d."workspace_id" = s."workspace_id"
  AND d."id" = s."document_id"
  AND d."kind" IN ('invoice', 'proforma')
  AND d."reminder_armed_due_on" IS NULL;
