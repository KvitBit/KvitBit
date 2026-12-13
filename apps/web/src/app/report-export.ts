import { ExportId, type WorkspaceId } from "@kvitbit/domain/contract";
import { Api } from "@kvitbit/ui-port";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { SessionState } from "./session";

interface ExportScope {
  readonly session: SessionState;
  readonly workspaceId: WorkspaceId;
}

export const reportExportKey = ({ session, workspaceId }: ExportScope) => {
  const userId = session._tag === "SignedIn" ? session.user.id : "";
  return `kvitbit:report-export:${userId}:${workspaceId}`;
};

const readExportId = Schema.is(ExportId);

/** The archive export this user last started in a Workspace (survives a reload). */
export const readReportExport = (key: string) =>
  Effect.flatMap(LocalStore, (store) => store.keyValue.get("local", key)).pipe(
    Effect.map((id) => id.pipe(Option.filter(readExportId), Option.getOrNull)),
  );

export const clearReportExport = Effect.fn("clearReportExport")(function* ({
  key,
  id,
}: {
  readonly key: string;
  readonly id: ExportId;
}) {
  const store = yield* LocalStore;
  const stored = yield* store.keyValue.get("local", key);
  if (Option.contains(stored, id)) yield* store.keyValue.remove("local", key);
});

/** Starts the archive export online and remembers its id. Run it with `settle` from app/api. */
export const startReportExport = Effect.fn("startReportExport")(function* ({
  workspaceId,
  key,
}: {
  readonly workspaceId: WorkspaceId;
  readonly key: string;
}) {
  const store = yield* LocalStore;
  const requestKey = yield* Api.uuidV7;
  const job = yield* store.online((client) =>
    client.reports.startExport({
      params: { workspaceId },
      headers: Api.idempotencyHeaders(requestKey),
    }),
  );
  yield* store.keyValue.set("local", key, job.id);
  return job;
});
