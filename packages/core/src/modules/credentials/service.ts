/**
 * Core `Credentials` service tag (ADR-0017): owns Workspace API keys, MCP Workspace grants,
 * uniform `roleScopeCeiling` enforcement, API-key self-revoke, and transactional membership checks.
 */
import type { Caller, Forbidden, Invalid, NotFound, Unavailable } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type {
  CreateApiKeyInput,
  CreatedApiKey,
  CredentialAccessMode,
  McpWorkspaceGrantRow,
  UpsertedMcpGrant,
  UpsertMcpGrantInput,
  WorkspaceApiKeyRow,
} from "./model";

export class Credentials extends Context.Service<
  Credentials,
  {
    readonly listApiKeys: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<WorkspaceApiKeyRow>, Forbidden | Unavailable>;
    readonly createApiKey: (
      caller: Caller,
      input: CreateApiKeyInput,
    ) => Effect.Effect<CreatedApiKey, Forbidden | Invalid | Unavailable>;
    readonly revokeApiKey: (
      caller: Caller,
      keyId: string,
    ) => Effect.Effect<
      { readonly access: CredentialAccessMode },
      Forbidden | NotFound | Unavailable
    >;
    readonly revokeCurrentApiKey: (
      caller: Caller,
    ) => Effect.Effect<
      { readonly keyId: string; readonly access: CredentialAccessMode },
      Forbidden | NotFound | Unavailable
    >;
    readonly listConnectedApps: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<McpWorkspaceGrantRow>, Forbidden | Unavailable>;
    readonly revokeConnectedApp: (
      caller: Caller,
      grantId: string,
    ) => Effect.Effect<void, Forbidden | NotFound | Unavailable>;
    readonly upsertMcpGrant: (
      caller: Caller,
      input: UpsertMcpGrantInput,
    ) => Effect.Effect<UpsertedMcpGrant, Forbidden | NotFound | Unavailable>;
  }
>()("@kvitbit/core/modules/credentials/service/Credentials") {}
