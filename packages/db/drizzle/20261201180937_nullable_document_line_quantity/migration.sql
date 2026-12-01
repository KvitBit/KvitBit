ALTER TABLE "document_lines" ALTER COLUMN "quantity" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "document_lines" ALTER COLUMN "quantity" DROP NOT NULL;