CREATE TABLE "system_notices" (
	"id" uuid PRIMARY KEY,
	"severity" "alert_severity" NOT NULL,
	"body_cs" text NOT NULL,
	"body_en" text NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone,
	"dismissible" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "system_notices_window_idx" ON "system_notices" ("starts_at","ends_at");