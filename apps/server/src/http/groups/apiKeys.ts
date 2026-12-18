/**
 * `apiKeys` group handlers (http-mcp-contracts 2.2 & 3.5.3; ADR-0017):
 * thin transport layer over Core's `Credentials` service.
 */
import {
  API_PREFIX,
  Api,
  ApiKeyId,
  ApiKeyToken,
  type ApiKeyView,
  apiKeyDisplayPrefix,
  expandAccess,
} from "@kvitbit/api-contract";
import { Credentials, type CredentialsModule } from "@kvitbit/core";
import { Invalid } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { Analytics } from "../../runtime/analytics";
import { setLocation } from "../conventions";
import { normalizeStoredAccess, requireMemberCaller } from "./credentials/helpers";

const toApiKeyView = (row: CredentialsModule.WorkspaceApiKeyRow): ApiKeyView => {
  const id = ApiKeyId.make(row.id);
  const granted = normalizeStoredAccess({ access: row.access, scopes: row.scopes });
  return {
    id,
    name: row.name,
    prefix: row.prefix || apiKeyDisplayPrefix(id),
    access: granted.access,
    scopes: granted.scopes,
    createdBy: {
      userId: row.createdBy,
      name: row.creatorName ?? "",
    },
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
  };
};

const parseExpiresAt = Effect.fnUntraced(function* (expiresOn: string | undefined) {
  if (expiresOn === undefined) return null;
  const parsed = DateTime.make(`${expiresOn}T23:59:59.999Z`);
  if (parsed._tag === "None") {
    return yield* Invalid.make({ issues: [{ path: ["expiresOn"], code: "request.malformed" }] });
  }
  return DateTime.formatIso(parsed.value);
});

export const ApiKeysGroupLive = HttpApiBuilder.group(
  Api,
  "apiKeys",
  Effect.fnUntraced(function* (handlers) {
    const credentials = yield* Credentials;
    const analytics = yield* Analytics;

    return handlers
      .handle(
        "listApiKeys",
        Effect.fnUntraced(function* () {
          const caller = yield* requireMemberCaller;
          const rows = yield* credentials.listApiKeys(caller);
          return Arr.map(rows, toApiKeyView);
        }),
      )
      .handle(
        "createApiKey",
        Effect.fnUntraced(function* ({ params, payload }) {
          const caller = yield* requireMemberCaller;
          const granted = expandAccess(payload);
          const expiresAt = yield* parseExpiresAt(payload.expiresOn);
          const created = yield* credentials.createApiKey(caller, {
            name: payload.name,
            access: granted.access,
            scopes: granted.scopes,
            expiresAt,
          });
          yield* setLocation(
            `${API_PREFIX}/workspaces/${params.workspaceId}/api-keys/${created.key.id}`,
          );
          yield* analytics.capture({
            event: "api_key_created",
            userId: caller.userId,
            workspaceId: caller.workspaceId,
            access: granted.access,
          });
          return {
            key: toApiKeyView(created.key),
            secret: ApiKeyToken.make(created.secret),
          };
        }),
      )
      .handle(
        "revokeApiKey",
        Effect.fnUntraced(function* ({ params }) {
          const caller = yield* requireMemberCaller;
          const { access } = yield* credentials.revokeApiKey(caller, params.keyId);
          yield* analytics.capture({
            event: "api_key_revoked",
            userId: caller.userId,
            workspaceId: caller.workspaceId,
            access,
          });
        }),
      );
  }),
);
