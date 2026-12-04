import { ExportId, type WorkspaceId } from "@kvitbit/domain/contract";
import { Api } from "@kvitbit/ui-port";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { Client } from "./api";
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
const storageUnavailable = () => "storage-unavailable" as const;

export const readReportExport = (key: string) =>
  Effect.try({
    try: () => globalThis.localStorage.getItem(key),
    catch: storageUnavailable,
  }).pipe(
    Effect.map((id) => (readExportId(id) ? id : null)),
    Effect.orElseSucceed(() => null),
  );

const writeReportExport = (key: string, id: ExportId) =>
  Effect.try({
    try: () => globalThis.localStorage.setItem(key, id),
    catch: storageUnavailable,
  }).pipe(Effect.ignore);

export const clearReportExport = ({ key, id }: { readonly key: string; readonly id: ExportId }) =>
  Effect.try({
    try: () => {
      const storage = globalThis.localStorage;
      if (storage.getItem(key) === id) storage.removeItem(key);
    },
    catch: storageUnavailable,
  }).pipe(Effect.ignore);

export const startReportExport = ({
  client,
  workspaceId,
  key,
}: {
  readonly client: Client;
  readonly workspaceId: WorkspaceId;
  readonly key: string;
}) =>
  Api.uuidV7.pipe(
    Effect.flatMap((requestKey) =>
      client.reports.startExport({
        params: { workspaceId },
        headers: Api.idempotencyHeaders(requestKey),
      }),
    ),
    Effect.tap((job) => writeReportExport(key, job.id)),
  );
