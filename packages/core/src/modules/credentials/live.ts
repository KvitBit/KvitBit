/**
 * Live `Credentials` module implementation and `MemberCredentialsRevokerLive` seam (ADR-0017).
 * Enforces `roleScopeCeiling` uniformly across API keys and MCP grants and re-checks active
 * membership via `authorizeWorkspaceWrite` inside every mutating transaction.
 */
import type { Action, Caller, Role, Scope, UserId } from "@kvitbit/domain/contract";
import { Forbidden, Invalid, NotFound, SCOPE_AREAS } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as EffectString from "effect/String";
import { can, roleScopeCeiling } from "../../policy/can";
import { authorizeInWorkspace, authorizeWorkspaceWrite } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { orUnavailable } from "../../shared/errors";
import { IdGenerator } from "../../shared/ids";
import { CoreStore, type StoreUnavailable } from "../../store/CoreStore";
import { Alerts } from "../notifications/emit";
import { MemberCredentialsRevoker, UserDirectory } from "../workspaces/ports";
import { WorkspacesRepo } from "../workspaces/repo";
import { nowIso, storeOnly } from "../workspaces/rules";
import type {
  CreateApiKeyInput,
  McpWorkspaceGrantRow,
  UpsertMcpGrantInput,
  WorkspaceApiKeyRow,
} from "./model";
import { ApiKeyGenerator } from "./ports";
import { CredentialsRepo } from "./repo";
import { Credentials } from "./service";

const ALL_SCOPES: ReadonlyArray<Scope> = EffectArray.flatMap(SCOPE_AREAS, (area) => [
  `${area}:read` as const,
  `${area}:write` as const,
]);
const READ_BY_AREA = new Map<string, Scope>(
  EffectArray.map(SCOPE_AREAS, (area) => [area, `${area}:read` as const]),
);

const normalizeScopes = (scopes: ReadonlyArray<Scope>): ReadonlyArray<Scope> => {
  const wanted = new Set<Scope>();
  for (const scope of scopes) {
    wanted.add(scope);
    const [area, level] = EffectString.split(scope, ":");
    if (level === "write") {
      const read = READ_BY_AREA.get(area);
      if (read !== undefined) wanted.add(read);
    }
  }
  return EffectArray.filter(ALL_SCOPES, (s) => wanted.has(s));
};

const enforceCeiling = Effect.fnUntraced(function* (
  role: Role,
  scopes: ReadonlyArray<Scope>,
  action: Action,
  requested?: ReadonlyArray<Scope>,
) {
  if (scopes.length === 0) return yield* Forbidden.make({ action });
  const ceiling = new Set(roleScopeCeiling(role));
  const requestedSet = requested === undefined ? undefined : new Set(requested);
  for (const scope of scopes) {
    if (!ceiling.has(scope)) return yield* Forbidden.make({ action });
    if (requestedSet !== undefined && !requestedSet.has(scope)) {
      return yield* Forbidden.make({ action });
    }
  }
});

interface CredentialServices {
  readonly store: CoreStore["Service"];
  readonly repo: CredentialsRepo["Service"];
  readonly workspaces: WorkspacesRepo["Service"];
  readonly directory: UserDirectory["Service"];
  readonly keyGen: ApiKeyGenerator["Service"];
  readonly alerts: Alerts["Service"];
  readonly context: Context.Context<CoreStore | IdGenerator>;
}

const lookupNames = Effect.fnUntraced(function* (
  directory: UserDirectory["Service"],
  ids: ReadonlyArray<UserId>,
) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map<UserId, string>();
  const users = yield* directory.lookup(unique);
  return new Map(EffectArray.map(users, (u) => [u.userId, u.name]));
});

const hydrateKeyNames = Effect.fnUntraced(function* (
  directory: UserDirectory["Service"],
  rows: ReadonlyArray<WorkspaceApiKeyRow>,
) {
  const missing = EffectArray.map(
    EffectArray.filter(rows, (r) => r.creatorName === null),
    (r) => r.createdBy,
  );
  if (missing.length === 0) return rows;
  const names = yield* lookupNames(directory, missing);
  return EffectArray.map(rows, (row) => ({
    ...row,
    creatorName: row.creatorName ?? names.get(row.createdBy) ?? "",
  }));
});

const hydrateGrantNames = Effect.fnUntraced(function* (
  directory: UserDirectory["Service"],
  rows: ReadonlyArray<McpWorkspaceGrantRow>,
) {
  const missing = EffectArray.map(
    EffectArray.filter(rows, (r) => r.memberName === null),
    (r) => r.userId,
  );
  if (missing.length === 0) return rows;
  const names = yield* lookupNames(directory, missing);
  return EffectArray.map(rows, (row) => ({
    ...row,
    memberName: row.memberName ?? names.get(row.userId) ?? "",
  }));
});

const validateCreateInput = Effect.fnUntraced(function* (input: CreateApiKeyInput) {
  const name = EffectString.trim(input.name);
  if (name.length === 0) {
    return yield* Invalid.make({ issues: [{ path: ["name"], code: "request.malformed" }] });
  }
  const nowMillis = yield* Clock.currentTimeMillis;
  const now = DateTime.formatIso(DateTime.makeUnsafe(nowMillis));
  if (input.expiresAt !== null) {
    const expMs = Date.parse(input.expiresAt);
    if (Number.isNaN(expMs) || expMs <= nowMillis) {
      return yield* Invalid.make({ issues: [{ path: ["expiresOn"], code: "request.malformed" }] });
    }
  }
  return { name, now, scopes: normalizeScopes(input.scopes) };
});

const listApiKeys = Effect.fn("Credentials.listApiKeys")(function* (
  services: CredentialServices,
  caller: Caller,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "apiKey.manage");
  const rows = yield* services.repo.listApiKeys(workspaceId);
  return yield* hydrateKeyNames(services.directory, rows);
});

const createApiKey = Effect.fn("Credentials.createApiKey")(function* (
  services: CredentialServices,
  caller: Caller,
  input: CreateApiKeyInput,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "apiKey.manage");
  const validated = yield* validateCreateInput(input);
  const issued = yield* services.keyGen.generate;

  return yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.workspaces.lockWorkspace(workspaceId));
      if (workspace.closed) return yield* Forbidden.make({ action: "apiKey.manage" });
      const { caller: fresh } = yield* authorizeWorkspaceWrite(
        services.workspaces,
        caller,
        "apiKey.manage",
      );
      if (fresh._tag !== "Member") return yield* Forbidden.make({ action: "apiKey.manage" });
      yield* enforceCeiling(fresh.role, validated.scopes, "apiKey.manage");

      const inserted = yield* services.repo.insertApiKey({
        id: issued.keyId,
        workspaceId,
        revision: 1,
        name: validated.name,
        prefix: issued.start,
        keyHash: issued.hash,
        access: input.access,
        scopes: validated.scopes,
        createdBy: fresh.userId,
        creatorName: null,
        createdAt: validated.now,
        lastUsedAt: null,
        expiresAt: input.expiresAt,
        enabled: input.enabled ?? true,
      });
      const [hydrated] = yield* hydrateKeyNames(services.directory, [inserted]);
      const key = hydrated ?? inserted;

      yield* appendAudit(fresh, {
        workspaceId,
        subject: { entity: "ApiKey", id: key.id },
        action: "apiKey.create",
        revision: null,
        changes: [{ path: "name", before: null, after: key.name }],
      });
      yield* services.alerts.emit({
        workspaceId,
        params: {
          topic: "workspace.api_key_created",
          version: 1,
          apiKeyId: key.id,
          name: key.name,
        },
        actorUserId: fresh.userId,
        resource: { type: "ApiKey", id: key.id },
        dedupeKey: `workspace.api_key_created:${key.id}`,
      });
      return { key, secret: issued.token };
    }),
  );
});

const revokeApiKey = Effect.fn("Credentials.revokeApiKey")(function* (
  services: CredentialServices,
  caller: Caller,
  keyId: string,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "apiKey.manage");
  return yield* services.store.transaction(
    Effect.gen(function* () {
      yield* storeOnly(services.workspaces.lockWorkspace(workspaceId));
      const { caller: fresh } = yield* authorizeWorkspaceWrite(
        services.workspaces,
        caller,
        "apiKey.manage",
      );
      const deleted = yield* services.repo.deleteApiKey(workspaceId, keyId);
      if (Option.isNone(deleted)) return yield* NotFound.make({ entity: "ApiKey", id: keyId });
      yield* appendAudit(fresh, {
        workspaceId,
        subject: { entity: "ApiKey", id: deleted.value.id },
        action: "apiKey.revoke",
        revision: null,
        changes: [{ path: "name", before: deleted.value.name, after: null }],
      });
      return { access: deleted.value.access };
    }),
  );
});

const revokeCurrentApiKey = Effect.fn("Credentials.revokeCurrentApiKey")(function* (
  services: CredentialServices,
  caller: Caller,
) {
  if (caller._tag !== "Member" || caller.client === null || caller.client.kind !== "api_key") {
    return yield* Forbidden.make({ action: "apiKey.manage" });
  }
  const keyId = caller.client.id;
  const workspaceId = caller.workspaceId;
  return yield* services.store.transaction(
    Effect.gen(function* () {
      const deleted = yield* services.repo.deleteApiKey(workspaceId, keyId);
      if (Option.isNone(deleted)) return yield* NotFound.make({ entity: "ApiKey", id: keyId });
      yield* appendAudit(caller, {
        workspaceId,
        subject: { entity: "ApiKey", id: deleted.value.id },
        action: "apiKey.revoke",
        revision: null,
        changes: [{ path: "name", before: deleted.value.name, after: null }],
      });
      return { keyId: deleted.value.id, access: deleted.value.access };
    }),
  );
});

const listConnectedApps = Effect.fn("Credentials.listConnectedApps")(function* (
  services: CredentialServices,
  caller: Caller,
) {
  if (caller._tag !== "Member") return yield* Forbidden.make({ action: "grant.read.own" });
  const canReadAll = can(caller, "grant.read.all");
  if (!(canReadAll || can(caller, "grant.read.own"))) {
    return yield* Forbidden.make({ action: "grant.read.own" });
  }
  const rows = yield* services.repo.listMcpGrants(
    caller.workspaceId,
    canReadAll ? undefined : caller.userId,
  );
  return yield* hydrateGrantNames(services.directory, rows);
});

const revokeConnectedApp = Effect.fn("Credentials.revokeConnectedApp")(function* (
  services: CredentialServices,
  caller: Caller,
  grantId: string,
) {
  if (
    caller._tag !== "Member" ||
    !(can(caller, "grant.revoke.own") || can(caller, "grant.revoke.all"))
  ) {
    return yield* Forbidden.make({ action: "grant.revoke.own" });
  }
  const workspaceId = caller.workspaceId;
  yield* services.store.transaction(
    Effect.gen(function* () {
      yield* storeOnly(services.workspaces.lockWorkspace(workspaceId));
      const found = yield* services.repo.findMcpGrant(workspaceId, grantId);
      if (Option.isNone(found)) return yield* NotFound.make({ entity: "McpGrant", id: grantId });
      const isOwn = found.value.userId === caller.userId;
      const requiredAction: Action = isOwn ? "grant.revoke.own" : "grant.revoke.all";
      const { caller: fresh } = yield* authorizeWorkspaceWrite(
        services.workspaces,
        caller,
        requiredAction,
      );
      yield* services.repo.deleteMcpGrant(workspaceId, grantId);
      yield* appendAudit(fresh, {
        workspaceId,
        subject: { entity: "McpGrant", id: found.value.id },
        action: "grant.revoke",
        revision: null,
        changes: [
          { path: "name", before: found.value.clientName ?? found.value.clientId, after: null },
          ...(isOwn ? [] : [{ path: "onBehalfOf", before: null, after: found.value.userId }]),
        ],
      });
    }),
  );
});

const upsertMcpGrant = Effect.fn("Credentials.upsertMcpGrant")(function* (
  services: CredentialServices,
  caller: Caller,
  input: UpsertMcpGrantInput,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "grant.create");
  const normalized = normalizeScopes(input.scopes);
  const now = yield* nowIso;

  return yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.workspaces.lockWorkspace(workspaceId));
      if (workspace.closed) return yield* NotFound.make({ entity: "Workspace", id: workspaceId });
      const { caller: fresh } = yield* authorizeWorkspaceWrite(
        services.workspaces,
        caller,
        "grant.create",
      );
      if (fresh._tag !== "Member") return yield* Forbidden.make({ action: "grant.create" });
      yield* enforceCeiling(fresh.role, normalized, "grant.create", input.requestedScopes);

      const saved = yield* services.repo.upsertMcpGrant({
        id: input.id,
        workspaceId,
        revision: 1,
        userId: fresh.userId,
        clientId: input.clientId,
        clientName: null,
        redirectUris: [],
        memberName: null,
        access: input.access,
        scopes: normalized,
        wireScopes: [...input.wireScopes],
        createdAt: now,
        updatedAt: now,
        lastUsedAt: null,
      });
      return {
        id: saved.id,
        access: saved.access,
        scopes: saved.scopes,
        wireScopes: saved.wireScopes,
      };
    }),
  );
});

const bindCredentialOperation =
  (services: CredentialServices) =>
  <Args extends ReadonlyArray<unknown>, A, E>(
    operation: (
      services: CredentialServices,
      ...args: Args
    ) => Effect.Effect<A, E | StoreUnavailable, CoreStore | IdGenerator>,
  ) =>
  (...args: Args) =>
    operation(services, ...args).pipe(Effect.provideContext(services.context), orUnavailable);

export const CredentialsLive: Layer.Layer<
  Credentials,
  never,
  | CoreStore
  | IdGenerator
  | CredentialsRepo
  | WorkspacesRepo
  | UserDirectory
  | ApiKeyGenerator
  | Alerts
> = Layer.effect(
  Credentials,
  Effect.gen(function* () {
    const store = yield* CoreStore;
    const buildContext = yield* Effect.context<CoreStore | IdGenerator>();
    const context = Context.pick(CoreStore, IdGenerator)(buildContext);
    const services: CredentialServices = {
      store,
      repo: yield* CredentialsRepo,
      workspaces: yield* WorkspacesRepo,
      directory: yield* UserDirectory,
      keyGen: yield* ApiKeyGenerator,
      alerts: yield* Alerts,
      context,
    };
    const bind = bindCredentialOperation(services);
    return Credentials.of({
      listApiKeys: bind(listApiKeys),
      createApiKey: bind(createApiKey),
      revokeApiKey: bind(revokeApiKey),
      revokeCurrentApiKey: bind(revokeCurrentApiKey),
      listConnectedApps: bind(listConnectedApps),
      revokeConnectedApp: bind(revokeConnectedApp),
      upsertMcpGrant: bind(upsertMcpGrant),
    });
  }),
);

export const MemberCredentialsRevokerLive: Layer.Layer<
  MemberCredentialsRevoker,
  never,
  CredentialsRepo
> = CredentialsRepo.pipe(
  Effect.service,
  Effect.map((repo) =>
    MemberCredentialsRevoker.of({
      revokeForMember: repo.revokeForMember,
    }),
  ),
  Layer.effect(MemberCredentialsRevoker),
);
