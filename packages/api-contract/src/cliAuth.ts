/** CLI OAuth-style secret-URL sign-in schemas. */
import { Role, Scope, WorkspaceId } from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import { AccessMode, AccessRequest } from "./access";
import { ApiKeyId } from "./api-key";

export const CliAuthStartRequest = Schema.Struct({
  deviceName: Schema.optional(Schema.String),
});
export type CliAuthStartRequest = typeof CliAuthStartRequest.Type;

export const CliAuthStartResponse = Schema.Struct({
  authorizeUrl: Schema.String,
  pollToken: Schema.String,
  expiresAt: Schema.String,
  pollIntervalMs: Schema.Int,
});
export type CliAuthStartResponse = typeof CliAuthStartResponse.Type;

export const CliAuthPollRequest = Schema.Struct({
  pollToken: Schema.NonEmptyString,
});
export type CliAuthPollRequest = typeof CliAuthPollRequest.Type;

export const CliAuthPollResponse = Schema.Union([
  Schema.TaggedStruct("Pending", {}),
  Schema.TaggedStruct("Approved", {
    apiKey: Schema.String,
    workspaceId: WorkspaceId,
    workspaceName: Schema.String,
    keyId: ApiKeyId,
    keyName: Schema.String,
    access: AccessMode,
    scopes: Schema.Array(Scope),
  }),
  Schema.TaggedStruct("Denied", {}),
  Schema.TaggedStruct("Expired", {}),
]);
export type CliAuthPollResponse = typeof CliAuthPollResponse.Type;

export const CliAuthWorkspace = Schema.Struct({
  id: WorkspaceId,
  name: Schema.String,
  role: Role,
  grantableScopes: Schema.Array(Scope),
});
export type CliAuthWorkspace = typeof CliAuthWorkspace.Type;

export const CliAuthSessionView = Schema.Struct({
  deviceName: Schema.String,
  defaultKeyName: Schema.String,
  expiresAt: Schema.String,
  workspaces: Schema.Array(CliAuthWorkspace),
});
export type CliAuthSessionView = typeof CliAuthSessionView.Type;

export const CliAuthDecision = Schema.Union([
  Schema.TaggedStruct("Approve", {
    workspace: WorkspaceId,
    name: Schema.NonEmptyString,
    grant: AccessRequest,
  }),
  Schema.TaggedStruct("Deny", {}),
]);
export type CliAuthDecision = typeof CliAuthDecision.Type;

export const CliAuthDecideResponse = Schema.Union([
  Schema.TaggedStruct("Approved", {
    workspaceId: WorkspaceId,
    workspaceName: Schema.String,
    keyName: Schema.String,
  }),
  Schema.TaggedStruct("Denied", {}),
]);
export type CliAuthDecideResponse = typeof CliAuthDecideResponse.Type;

export const CliAuthWhoamiResponse = Schema.Struct({
  workspaceId: WorkspaceId,
  workspaceName: Schema.String,
  keyId: ApiKeyId,
  keyName: Schema.String,
  scopes: Schema.Array(Scope),
});
export type CliAuthWhoamiResponse = typeof CliAuthWhoamiResponse.Type;
