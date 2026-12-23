/**
 * Core domain models for Workspace API keys and MCP Workspace grants (ADR-0017).
 * Credentials belong to the Kvitbit domain (`public.workspace_api_keys` and
 * `public.mcp_workspace_grants`), not Better Auth (`auth.*`).
 */
import type { Scope } from "@kvitbit/domain/contract";
import {
  Scope as ScopeSchema,
  UserId as UserIdSchema,
  WorkspaceId as WorkspaceIdSchema,
} from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";

export const CredentialAccessMode = Schema.Literals(["read", "read_write", "custom"]);
export type CredentialAccessMode = typeof CredentialAccessMode.Type;

export const WorkspaceApiKeyRowSchema = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceIdSchema,
  revision: Schema.Finite,
  name: Schema.String,
  prefix: Schema.String,
  keyHash: Schema.String,
  access: CredentialAccessMode,
  scopes: Schema.Array(ScopeSchema),
  createdBy: UserIdSchema,
  creatorName: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  lastUsedAt: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
});
export type WorkspaceApiKeyRow = typeof WorkspaceApiKeyRowSchema.Type;

export const McpWorkspaceGrantRowSchema = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceIdSchema,
  revision: Schema.Finite,
  userId: UserIdSchema,
  clientId: Schema.String,
  clientName: Schema.NullOr(Schema.String),
  redirectUris: Schema.Array(Schema.String),
  memberName: Schema.NullOr(Schema.String),
  access: CredentialAccessMode,
  scopes: Schema.Array(ScopeSchema),
  wireScopes: Schema.Array(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  lastUsedAt: Schema.NullOr(Schema.String),
});
export type McpWorkspaceGrantRow = typeof McpWorkspaceGrantRowSchema.Type;

export interface CreateApiKeyInput {
  readonly name: string;
  readonly access: CredentialAccessMode;
  readonly scopes: ReadonlyArray<Scope>;
  readonly expiresAt: string | null;
  readonly enabled?: boolean;
}

export interface CreatedApiKey {
  readonly key: WorkspaceApiKeyRow;
  readonly secret: string;
}

export interface UpsertMcpGrantInput {
  readonly id: string;
  readonly clientId: string;
  readonly access: CredentialAccessMode;
  readonly scopes: ReadonlyArray<Scope>;
  readonly wireScopes: ReadonlyArray<string>;
  readonly requestedScopes?: ReadonlyArray<Scope>;
}

export interface UpsertedMcpGrant {
  readonly id: string;
  readonly access: CredentialAccessMode;
  readonly scopes: ReadonlyArray<Scope>;
  readonly wireScopes: ReadonlyArray<string>;
}
