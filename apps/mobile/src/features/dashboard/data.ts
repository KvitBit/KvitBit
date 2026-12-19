import type { WorkspaceId } from "@kvitbit/domain/contract";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import {
  DASHBOARD_LIST_LIMIT,
  parseDocumentSummaries,
  type RecentDashboardDocuments,
} from "./model";

export const loadRecentDocuments = ({
  store,
  workspaceId,
}: {
  readonly store: LocalStoreService;
  readonly workspaceId: WorkspaceId;
}) =>
  Effect.map(
    store.list({
      collection: "documents",
      workspaceId,
      query: { limit: 100 },
    }),
    (listed): RecentDashboardDocuments => ({
      items: parseDocumentSummaries(Arr.take(listed.value.items, DASHBOARD_LIST_LIMIT)),
      hasDocuments: listed.value.items.length > 0 || listed.value.nextCursor !== null,
    }),
  );
