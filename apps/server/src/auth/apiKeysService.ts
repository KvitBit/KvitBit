/**
 * Workspace API key service (ADR-0017): delegates persistence and authorization to Core's
 * `Credentials` service (`public.workspace_api_keys`) and maps rows onto HTTP `ApiKeyView`s.
 */

import {
  type Api,
  ApiKeyId,
  ApiKeyToken,
  type ApiKeyView,
  apiKeyDisplayPrefix,
  expandAccess,
} from "@kvitbit/api-contract";
import { Credentials, type WorkspaceApiKeyRow } from "@kvitbit/core";
import { Invalid, type MemberCaller } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Layer from "effect/Layer";
import { normalizeStoredAccess } from "../http/groups/credentials/helpers";

const toApiKeyView = (row: WorkspaceApiKeyRow): ApiKeyView => {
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

type CreateApiKeyPayload = HttpApiEndpoint.Request<
  typeof Api.groups.apiKeys.endpoints.createApiKey
>["payload"];

const makeListApiKeys = (credentials: Credentials["Service"]) =>
  Effect.fn("ApiKeysService.list")(function* (caller: MemberCaller) {
    const rows = yield* credentials.listApiKeys(caller);
    return Arr.map(rows, toApiKeyView);
  });

const makeCreateApiKey = (credentials: Credentials["Service"]) =>
  Effect.fn("ApiKeysService.create")(function* (
    caller: MemberCaller,
    payload: CreateApiKeyPayload,
  ) {
    const granted = expandAccess(payload);
    const expiresAt = yield* parseExpiresAt(payload.expiresOn);
    const created = yield* credentials.createApiKey(caller, {
      name: payload.name,
      access: granted.access,
      scopes: granted.scopes,
      expiresAt,
    });
    return {
      key: toApiKeyView(created.key),
      secret: ApiKeyToken.make(created.secret),
    };
  });

const makeRevokeApiKey = (credentials: Credentials["Service"]) =>
  Effect.fn("ApiKeysService.revoke")(function* (caller: MemberCaller, keyId: ApiKeyId) {
    const { access } = yield* credentials.revokeApiKey(caller, keyId);
    return access;
  });

export interface ApiKeysServiceApi {
  readonly list: ReturnType<typeof makeListApiKeys>;
  readonly create: ReturnType<typeof makeCreateApiKey>;
  readonly revoke: ReturnType<typeof makeRevokeApiKey>;
}

export class ApiKeysService extends Context.Service<ApiKeysService, ApiKeysServiceApi>()(
  "@kvitbit/server/auth/apiKeysService",
) {}

export const ApiKeysServiceLive: Layer.Layer<ApiKeysService, never, Credentials> = Layer.effect(
  ApiKeysService,
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    return ApiKeysService.of({
      list: makeListApiKeys(credentials),
      create: makeCreateApiKey(credentials),
      revoke: makeRevokeApiKey(credentials),
    });
  }),
);
