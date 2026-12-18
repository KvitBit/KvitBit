/**
 * `connectedApps` group handlers (http-mcp-contracts 3.5.3; ADR-0017):
 * thin transport layer over Core's `Credentials` service.
 */
import { Api, type ConnectedAppView } from "@kvitbit/api-contract";
import { Credentials, type CredentialsModule } from "@kvitbit/core";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { normalizeStoredAccess, redirectHostOf, requireMemberCaller } from "./credentials/helpers";

const toConnectedAppView = (row: CredentialsModule.McpWorkspaceGrantRow): ConnectedAppView => {
  const granted = normalizeStoredAccess({ access: row.access, scopes: row.scopes });
  return {
    grantId: row.id,
    client: {
      id: row.clientId,
      name: row.clientName ?? row.clientId,
      redirectHost: redirectHostOf(row.redirectUris),
    },
    member: {
      userId: row.userId,
      name: row.memberName ?? "",
    },
    access: granted.access,
    scopes: granted.scopes,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  };
};

export const ConnectedAppsGroupLive = HttpApiBuilder.group(
  Api,
  "connectedApps",
  Effect.fnUntraced(function* (handlers) {
    const credentials = yield* Credentials;

    return handlers
      .handle(
        "listConnectedApps",
        Effect.fnUntraced(function* () {
          const caller = yield* requireMemberCaller;
          const rows = yield* credentials.listConnectedApps(caller);
          return Arr.map(rows, toConnectedAppView);
        }),
      )
      .handle(
        "revokeConnectedApp",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* requireMemberCaller;
          yield* credentials.revokeConnectedApp(caller, params.grantId);
        }),
      );
  }),
);
