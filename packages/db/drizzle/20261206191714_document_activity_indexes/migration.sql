CREATE INDEX "deliveries_workspace_updated_idx" ON "deliveries" ("workspace_id","updated_at","id");--> statement-breakpoint
CREATE INDEX "payments_workspace_created_idx" ON "payments" ("workspace_id","created_at","id");--> statement-breakpoint
CREATE INDEX "share_view_events_workspace_at_idx" ON "share_view_events" ("workspace_id","at","id");