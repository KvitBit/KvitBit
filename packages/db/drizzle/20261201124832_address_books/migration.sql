CREATE TYPE "address_book_health" AS ENUM('healthy', 'unstable', 'damaged');--> statement-breakpoint
CREATE TYPE "address_book_kind" AS ENUM('carddav', 'vcf_url');--> statement-breakpoint
CREATE TYPE "contacts_backend" AS ENUM('builtin', 'byo');--> statement-breakpoint
CREATE TABLE "address_books" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "address_book_kind" NOT NULL,
	"url" text NOT NULL,
	"auth_ciphertext" text,
	"health" "address_book_health" DEFAULT 'healthy'::"address_book_health" NOT NULL,
	"outage_id" text,
	"unstable_since" timestamp with time zone,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"probe_attempt" integer DEFAULT 0 NOT NULL,
	"last_probe_at" timestamp with time zone,
	"next_probe_at" timestamp with time zone,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "address_books_workspace_id_id_unique" UNIQUE("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "book_id" uuid;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "remote_uid" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "remote_href" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "remote_etag" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "particulars_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "remote_missing_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "uid_synthetic" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "contacts_backend" "contacts_backend" DEFAULT 'builtin'::"contacts_backend" NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "address_book_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "contacts_remote_uid_unique" ON "contacts" ("workspace_id","book_id","remote_uid") WHERE "remote_uid" is not null;--> statement-breakpoint
CREATE INDEX "address_books_next_probe_at_idx" ON "address_books" ("next_probe_at");--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_address_book_fk" FOREIGN KEY ("workspace_id","book_id") REFERENCES "address_books"("workspace_id","id");--> statement-breakpoint
ALTER TABLE "address_books" ADD CONSTRAINT "address_books_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_address_book_fk" FOREIGN KEY ("id","address_book_id") REFERENCES "address_books"("workspace_id","id");--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_remote_complete" CHECK (("remote_uid" is null) = ("book_id" is null) and ("remote_uid" is null) = ("remote_href" is null));--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_byo_has_address_book" CHECK (("contacts_backend" = 'byo') = ("address_book_id" is not null));