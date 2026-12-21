/**
 * Persistence port for Workspace API keys and MCP Workspace grants (`CredentialsRepo`), plus its
 * transactional in-memory implementation on `MemoryTables`.
 */
import type { UserId, WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { StoreUnavailable } from "../../store/CoreStore";
import { type Collection, defineCollection, MemoryTables } from "../../store/tables";
import {
  type McpWorkspaceGrantRow,
  McpWorkspaceGrantRowSchema,
  type WorkspaceApiKeyRow,
  WorkspaceApiKeyRowSchema,
} from "./model";

export class CredentialsRepo extends Context.Service<
  CredentialsRepo,
  {
    readonly listApiKeys: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ReadonlyArray<WorkspaceApiKeyRow>, StoreUnavailable>;
    readonly insertApiKey: (
      row: WorkspaceApiKeyRow,
    ) => Effect.Effect<WorkspaceApiKeyRow, StoreUnavailable>;
    readonly deleteApiKey: (
      workspaceId: WorkspaceId,
      keyId: string,
    ) => Effect.Effect<Option.Option<WorkspaceApiKeyRow>, StoreUnavailable>;
    readonly listMcpGrants: (
      workspaceId: WorkspaceId,
      userId?: UserId,
    ) => Effect.Effect<ReadonlyArray<McpWorkspaceGrantRow>, StoreUnavailable>;
    readonly findMcpGrant: (
      workspaceId: WorkspaceId,
      grantId: string,
    ) => Effect.Effect<Option.Option<McpWorkspaceGrantRow>, StoreUnavailable>;
    readonly upsertMcpGrant: (
      row: McpWorkspaceGrantRow,
    ) => Effect.Effect<McpWorkspaceGrantRow, StoreUnavailable>;
    readonly deleteMcpGrant: (
      workspaceId: WorkspaceId,
      grantId: string,
    ) => Effect.Effect<Option.Option<McpWorkspaceGrantRow>, StoreUnavailable>;
    readonly revokeForMember: (
      workspaceId: WorkspaceId,
      userId: UserId,
    ) => Effect.Effect<void, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/credentials/repo/CredentialsRepo") {}

const WorkspaceApiKeysTable = defineCollection<WorkspaceApiKeyRow>({
  name: "workspace_api_keys",
  entity: "ApiKey",
  schema: WorkspaceApiKeyRowSchema,
});

const McpWorkspaceGrantsTable = defineCollection<McpWorkspaceGrantRow>({
  name: "mcp_workspace_grants",
  entity: "McpGrant",
  schema: McpWorkspaceGrantRowSchema,
});

export const CredentialsRepoMemory: Layer.Layer<CredentialsRepo, never, MemoryTables> =
  Layer.effect(
    CredentialsRepo,
    Effect.gen(function* () {
      const tables = yield* MemoryTables;
      const apiKeys = tables.collection(WorkspaceApiKeysTable);
      const grants = tables.collection(McpWorkspaceGrantsTable);
      return CredentialsRepo.of({
        listApiKeys: makeListApiKeysMemory(apiKeys),
        insertApiKey: makeInsertApiKeyMemory(apiKeys),
        deleteApiKey: makeDeleteApiKeyMemory(apiKeys),
        listMcpGrants: makeListMcpGrantsMemory(grants),
        findMcpGrant: grants.find,
        upsertMcpGrant: makeUpsertMcpGrantMemory(grants),
        deleteMcpGrant: makeDeleteMcpGrantMemory(grants),
        revokeForMember: makeRevokeForMemberMemory(apiKeys, grants),
      });
    }),
  );

const makeListApiKeysMemory = (apiKeys: Collection<WorkspaceApiKeyRow>) =>
  Effect.fn("CredentialsRepoMemory.listApiKeys")((workspaceId: WorkspaceId) =>
    Effect.map(apiKeys.list(workspaceId), (rows) =>
      sortDesc(EffectArray.filter(rows, (r) => r.enabled)),
    ),
  );

const makeInsertApiKeyMemory = (apiKeys: Collection<WorkspaceApiKeyRow>) =>
  Effect.fn("CredentialsRepoMemory.insertApiKey")((row: WorkspaceApiKeyRow) =>
    dieUnexpected(apiKeys.insert(row)),
  );

const makeDeleteApiKeyMemory = (apiKeys: Collection<WorkspaceApiKeyRow>) =>
  Effect.fn("CredentialsRepoMemory.deleteApiKey")(function* (
    workspaceId: WorkspaceId,
    keyId: string,
  ) {
    const found = yield* apiKeys.find(workspaceId, keyId);
    if (Option.isNone(found)) return Option.none();
    yield* dieUnexpected(apiKeys.remove(workspaceId, keyId, found.value.revision));
    return found;
  });

const makeListMcpGrantsMemory = (grants: Collection<McpWorkspaceGrantRow>) =>
  Effect.fn("CredentialsRepoMemory.listMcpGrants")((workspaceId: WorkspaceId, userId?: UserId) =>
    Effect.map(grants.list(workspaceId), (rows) => {
      const matching =
        userId === undefined ? rows : EffectArray.filter(rows, (r) => r.userId === userId);
      return sortDesc(matching);
    }),
  );

const makeUpsertMcpGrantMemory = (grants: Collection<McpWorkspaceGrantRow>) =>
  Effect.fn("CredentialsRepoMemory.upsertMcpGrant")(function* (row: McpWorkspaceGrantRow) {
    const all = yield* grants.list(row.workspaceId);
    const existing = EffectArray.findFirst(
      all,
      (g) => g.clientId === row.clientId && g.userId === row.userId,
    );
    if (Option.isNone(existing)) {
      return yield* dieUnexpected(grants.insert(row));
    }
    const updated: McpWorkspaceGrantRow = {
      ...existing.value,
      access: row.access,
      scopes: row.scopes,
      wireScopes: row.wireScopes,
      updatedAt: row.updatedAt,
    };
    return yield* dieUnexpected(grants.update(updated, existing.value.revision));
  });

const makeDeleteMcpGrantMemory = (grants: Collection<McpWorkspaceGrantRow>) =>
  Effect.fn("CredentialsRepoMemory.deleteMcpGrant")(function* (
    workspaceId: WorkspaceId,
    grantId: string,
  ) {
    const found = yield* grants.find(workspaceId, grantId);
    if (Option.isNone(found)) return Option.none();
    yield* dieUnexpected(grants.remove(workspaceId, grantId, found.value.revision));
    return found;
  });

const makeRevokeForMemberMemory = (
  apiKeys: Collection<WorkspaceApiKeyRow>,
  grants: Collection<McpWorkspaceGrantRow>,
) =>
  Effect.fn("CredentialsRepoMemory.revokeForMember")(function* (
    workspaceId: WorkspaceId,
    userId: UserId,
  ) {
    const allKeys = yield* apiKeys.list(workspaceId);
    const memberKeys = EffectArray.filter(allKeys, (k) => k.createdBy === userId);
    for (const key of memberKeys) {
      yield* dieUnexpected(apiKeys.remove(workspaceId, key.id, key.revision));
    }
    const allGrants = yield* grants.list(workspaceId);
    const memberGrants = EffectArray.filter(allGrants, (g) => g.userId === userId);
    for (const grant of memberGrants) {
      yield* dieUnexpected(grants.remove(workspaceId, grant.id, grant.revision));
    }
  });

const isStoreUnavailable = Predicate.isTagged("StoreUnavailable");

const dieUnexpected = <A, E>(effect: Effect.Effect<A, E | StoreUnavailable>) =>
  effect.pipe(
    Effect.catchIf(
      (e): e is Exclude<E, StoreUnavailable> => !isStoreUnavailable(e),
      (e) => Effect.die(e),
    ),
  );

const sortDesc = <T extends { readonly createdAt: string; readonly id: string }>(
  rows: ReadonlyArray<T>,
): ReadonlyArray<T> =>
  [...rows].sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
    if (a.id === b.id) return 0;
    return a.id < b.id ? 1 : -1;
  });
