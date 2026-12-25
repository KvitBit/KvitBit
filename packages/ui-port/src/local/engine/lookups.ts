import { AccountPreferences, type WorkspaceLookups } from "@kvitbit/api-contract";
import { Forbidden, WORKSPACE_LOOKUPS, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { UiError } from "../../api/errors";
import { CachePlanner } from "../cache";
import { LOOKUP_SCHEMAS, type LookupKind, type LookupRequest, type LookupValue } from "../lookups";
import type { ScopeStorage } from "../ports";
import { databaseName, type Intent, type Reply, type StorageScope } from "../schema";
import { TemplateOverlay } from "../templateOverlay";
import { type Engine, EngineContext, isEphemeralSession } from "./context";
import { Reads } from "./reads";
import { type Dispatch, Sync } from "./sync";
import { Tracking } from "./tracking";

const ROW = "v1";
const Entry = Schema.Struct({ tag: Schema.String, body: Schema.Json });
type Entries = Partial<Record<LookupKind, typeof Entry.Type | null>>;
const decodeEntries = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.NullOr(Entry)),
);
const invalid = () => UiError.unexpected();
const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  Schema.decodeUnknownEffect(Schema.toCodecJson(schema));
type Decoders = {
  readonly [K in LookupKind]: (
    json: Schema.Json,
  ) => Effect.Effect<LookupValue<K>, Schema.SchemaError>;
};
const decoders: Decoders = {
  workspace: decode(LOOKUP_SCHEMAS.workspace),
  bankAccounts: decode(LOOKUP_SCHEMAS.bankAccounts),
  series: decode(LOOKUP_SCHEMAS.series),
  taxProfile: decode(LOOKUP_SCHEMAS.taxProfile),
  taxDefaults: decode(LOOKUP_SCHEMAS.taxDefaults),
  templates: decode(LOOKUP_SCHEMAS.templates),
  branding: decode(LOOKUP_SCHEMAS.branding),
  preferences: decode(LOOKUP_SCHEMAS.preferences),
};

const actions = {
  templates: "template.read",
  taxProfile: "workspace.settings",
  taxDefaults: "taxProfile.export",
  workspace: "workspace.read",
  series: "workspace.read",
  bankAccounts: "workspace.read",
  branding: "workspace.read",
  preferences: "workspace.read",
} as const;
const requireCurrent = Effect.fn("LocalEngine.requireCurrentLookup")(function* (
  engine: Engine,
  sent: Dispatch,
) {
  if (!(yield* Sync.stillCurrent(engine, sent))) return yield* UiError.signedOut;
  if ((yield* Tracking.access(engine, sent.scope)) === "denied")
    return yield* Forbidden.make({ action: "workspace.read" });
});

const withPending = Effect.fn("LocalEngine.pendingLookups")(function* (
  engine: Engine,
  sent: Dispatch,
  storage: ScopeStorage | null,
  request: LookupRequest,
  entries: Entries,
) {
  const entry = entries.templates;
  if (
    request.kind !== "templates" ||
    request.policy === "serverOnly" ||
    storage === null ||
    entry === undefined ||
    entry === null
  )
    return entries;
  const intents = yield* storage.readOutbox.pipe(Effect.mapError(EngineContext.storageFailure));
  yield* requireCurrent(engine, sent);
  if (!(yield* Tracking.snapshotsAllowed(engine, sent.scope)))
    return yield* Effect.fail(UiError.offline);
  return {
    ...entries,
    templates: { ...entry, body: TemplateOverlay.overlayTemplates(entry.body, intents) },
  };
});

const lookup = <K extends LookupKind>(
  engine: Engine,
  request: LookupRequest<K>,
): Effect.Effect<LookupValue<K>, UiError> =>
  Effect.gen(function* () {
    yield* EngineContext.settled(engine);
    const state = yield* Ref.get(engine.session);
    if (state._tag !== "Active" || state.paused) return yield* UiError.signedOut;
    const scope: StorageScope =
      request.workspaceId === undefined
        ? { _tag: "Account", userId: state.userId }
        : { _tag: "Workspace", userId: state.userId, workspaceId: request.workspaceId };
    const sent = yield* Sync.dispatch(engine, scope);
    const storage = yield* open(engine, scope);
    const cacheFirst = (request.policy ?? "cacheFirst") === "cacheFirst";
    const cached = yield* read(engine, scope, storage);
    yield* requireCurrent(engine, sent);
    if (cacheFirst && cached.entries[request.kind] !== undefined)
      return yield* withPending(engine, sent, storage, request, cached.entries).pipe(
        Effect.flatMap((values) => lookupValue(request.kind, values)),
      );
    const work = refresh(engine, sent, storage, request);
    const entries = yield* locked(engine, scope, work).pipe(
      Effect.catchIf(
        (error) =>
          request.policy !== "serverOnly" &&
          Reads.isUnreachable(error) &&
          cached.entries[request.kind] !== undefined,
        (error) =>
          Effect.logDebug("Lookup refresh unreachable; serving the cached entries", error).pipe(
            Effect.andThen(read(engine, scope, storage)),
            Effect.map((current) => current.entries),
          ),
      ),
    );
    yield* requireCurrent(engine, sent);
    return yield* withPending(engine, sent, storage, request, entries).pipe(
      Effect.flatMap((values) => lookupValue(request.kind, values)),
    );
  });

const refresh = Effect.fn("LocalEngine.refreshLookups")(function* (
  engine: Engine,
  sent: Dispatch,
  storage: ScopeStorage | null,
  request?: LookupRequest,
) {
  const { scope } = sent;
  yield* requireCurrent(engine, sent);
  const cursor =
    storage === null
      ? Option.none<string | null>()
      : yield* EngineContext.cursorBefore(scope, storage);
  const before = yield* read(engine, scope, storage);
  if (
    request !== undefined &&
    (request.policy ?? "cacheFirst") === "cacheFirst" &&
    before.entries[request.kind] !== undefined
  )
    return before.entries;
  const remote =
    scope._tag === "Workspace"
      ? workspaceDelta(engine, scope.workspaceId, before.entries, request?.kind)
      : preferencesDelta(engine, before.entries);
  const entries = yield* remote.pipe(
    Effect.tapError((error) =>
      engine.activation.withPermits(1)(Sync.invalidateAccess(engine, sent, error)),
    ),
  );
  return yield* applyRefresh(engine, sent, storage, before, entries, cursor);
});

const applyRefresh = Effect.fn("LocalEngine.applyLookupRefresh")(function* (
  engine: Engine,
  sent: Dispatch,
  storage: ScopeStorage | null,
  before: Snapshot,
  entries: Entries,
  cursor: Option.Option<string | null>,
) {
  // A new activation invalidates positive replies but may retain this cache.
  // Apply only the removal if the old request lost permission to a saved value.
  yield* requireCurrent(engine, sent).pipe(
    Effect.tapError((error) => {
      const logged = Effect.logDebug("Lookup reply outlived its activation", error);
      if (storage === null || !lostLookup(before.entries, entries)) return logged;
      return logged.pipe(
        Effect.andThen(persist(engine, sent, storage, before, {}, cursor)),
        Effect.ignore,
      );
    }),
  );
  if (storage !== null && entries !== before.entries && Option.getOrUndefined(cursor) !== null) {
    yield* persist(engine, sent, storage, before, entries, cursor).pipe(Effect.ignore);
  }
  return entries;
});

const lostLookup = (before: Entries, after: Entries) =>
  Arr.some(
    WORKSPACE_LOOKUPS,
    (kind) => before[kind] !== null && before[kind] !== undefined && after[kind] === null,
  );

const lookupValue = <K extends LookupKind>(
  kind: K,
  entries: Entries,
): Effect.Effect<LookupValue<K>, UiError> => {
  const entry = entries[kind];
  if (entry === undefined) return Effect.fail(UiError.offline);
  if (entry === null) return Effect.fail(Forbidden.make({ action: actions[kind] }));
  return decoders[kind](entry.body).pipe(Effect.mapError(invalid));
};

interface Snapshot {
  readonly entries: Entries;
  readonly generation: number;
}
const empty: Snapshot = { entries: {}, generation: 0 };

const read = Effect.fn("LocalEngine.readLookups")(function* (
  engine: Engine,
  scope: StorageScope,
  storage: ScopeStorage | null,
) {
  if (storage === null) return empty;
  const row = yield* storage.readLookup(ROW).pipe(Effect.orElseSucceed(() => Option.none()));
  // A concurrent redaction can block the snapshot while storage is reading it.
  if (Option.isNone(row) || !(yield* Tracking.snapshotsAllowed(engine, scope))) return empty;
  const entries = row.value.stale
    ? {}
    : Option.getOrElse(decodeEntries(row.value.body), () => ({}));
  return { entries, generation: row.value.generation } satisfies Snapshot;
});

const tagsOf = (entries: Entries, requested?: LookupKind) => {
  const tags: Partial<Record<keyof WorkspaceLookups, string>> = {};
  for (const kind of WORKSPACE_LOOKUPS) {
    const tag = entries[kind]?.tag;
    if (tag !== undefined && tag !== "") tags[kind] = tag;
  }
  // The taxpayer profile includes family data. Only an explicit read opts this scope in.
  if (requested === "taxProfile") tags.taxProfile ??= "";
  return tags;
};

const workspaceDelta = Effect.fn("LocalEngine.workspaceDelta")(function* (
  engine: Engine,
  id: string,
  entries: Entries,
  requested?: LookupKind,
) {
  const workspaceId = yield* Schema.decodeEffect(WorkspaceId)(id).pipe(Effect.mapError(invalid));
  const reply = yield* engine.remote.lookups(workspaceId, tagsOf(entries, requested));

  const next = { ...entries };
  let changed = false;
  for (const kind of WORKSPACE_LOOKUPS) {
    const item = reply[kind];
    if (
      item === undefined ||
      item._tag === "Current" ||
      (item._tag === "Denied" && entries[kind] === null)
    )
      continue;
    changed = true;
    next[kind] =
      item._tag === "Denied"
        ? null
        : {
            tag: item.tag,
            body: yield* Schema.encodeUnknownEffect(Schema.toCodecJson(LOOKUP_SCHEMAS[kind]))(
              item.value,
            ).pipe(Effect.mapError(invalid)),
          };
  }
  return changed ? next : entries;
});

const preferencesDelta = Effect.fn("LocalEngine.preferencesDelta")(function* (
  engine: Engine,
  entries: Entries,
) {
  const value = yield* engine.remote.preferences;
  const tag = String(value.revision);
  if (Number(entries.preferences?.tag) >= value.revision) return entries;
  const body = yield* Schema.encodeEffect(Schema.toCodecJson(AccountPreferences))(value).pipe(
    Effect.mapError(invalid),
  );
  return { preferences: { tag, body } };
});

const persist = Effect.fn("LocalEngine.persistLookups")(function* (
  engine: Engine,
  sent: Dispatch,
  storage: ScopeStorage,
  before: Snapshot,
  entries: Entries,
  cursor: Option.Option<string | null>,
) {
  const now = yield* engine.clock.now;
  const replace = (body: Entries) => {
    const plan = CachePlanner.planLookup(ROW, before.generation + 1, body, now);
    return storage.commitCache(EngineContext.tagRead(plan, cursor));
  };
  const saved = yield* Effect.result(replace(entries));
  if (saved._tag === "Failure") {
    const reason = saved.failure._tag === "StorageQuota" ? "quota" : "interrupted";
    if (sent.scope._tag === "Workspace" && (yield* Sync.stillCurrent(engine, sent)))
      yield* EngineContext.report(engine, sent.scope.workspaceId, reason);
    // Never retain a denied value. Advance the lookup generation even when
    // clearing it so a concurrent stale refresh cannot restore its contents.
    const cleared = yield* Effect.result(replace({}));
    if (cleared._tag === "Failure")
      return yield* Sync.evictSnapshots(engine, sent, storage, reason);
  }
  yield* EngineContext.publish(engine, { _tag: "Cache", scope: sent.scope, collections: [] });
});

const locked = (engine: Engine, scope: StorageScope, work: Effect.Effect<Entries, UiError>) =>
  engine.coordination.locksAvailable
    ? engine.coordination
        .withLock(`lookups:${databaseName(scope)}`, { wait: true }, work)
        .pipe(
          Effect.flatMap((result) =>
            result._tag === "Acquired" ? Effect.succeed(result.value) : Effect.fail(invalid()),
          ),
        )
    : work;

const open = Effect.fn("LocalEngine.openLookups")(function* (engine: Engine, scope: StorageScope) {
  const state = yield* Ref.get(engine.session);
  if (isEphemeralSession(state)) return null;
  if ((yield* Tracking.access(engine, scope)) === "denied")
    return yield* Forbidden.make({ action: "workspace.read" });
  if (scope._tag === "Workspace") yield* Tracking.track(engine, scope.workspaceId);
  return yield* EngineContext.withAdmission(
    engine,
    [scope],
    Effect.gen(function* () {
      if (!(yield* EngineContext.mayCache(engine, scope))) return null;
      if (!(yield* Tracking.snapshotsAllowed(engine, scope))) return null;
      return yield* EngineContext.cacheStorage(engine, scope);
    }),
  ).pipe(Effect.orElseSucceed(() => null));
});

const sync = Effect.fn("LocalEngine.syncLookups")(
  function* (engine: Engine, workspaceId?: string) {
    const state = yield* Ref.get(engine.session);
    if (state._tag !== "Active" || state.mode !== "stored" || state.paused) return;
    const scope: StorageScope =
      workspaceId === undefined
        ? { _tag: "Account", userId: state.userId }
        : { _tag: "Workspace", userId: state.userId, workspaceId };
    const sent = yield* Sync.dispatch(engine, scope);
    const storage = yield* open(engine, scope);
    if (storage === null) return;
    yield* locked(engine, scope, refresh(engine, sent, storage));
  },
  (effect) => Effect.ignore(effect),
);

const confirmedKind = (kind: Intent["kind"]) => {
  switch (kind) {
    case "templates.create":
    case "templates.update":
    case "templates.removeSchedule":
      return "templates";
    case "account.updatePreferences":
      return "preferences";
    case "workspace.updateSettings":
      return "workspace";
    case "branding.updateBranding":
      return "branding";
    default:
      return null;
  }
};

const revisionOf = Schema.decodeUnknownOption(Schema.Struct({ revision: Schema.Int }));

/** A confirmed edit is usable immediately, including when connectivity ends after the write. */
const confirmed = Effect.fn("LocalEngine.confirmedLookup")(
  function* (
    engine: Engine,
    sent: Dispatch,
    intent: Intent,
    reply: Reply,
    cursor: Option.Option<string | null>,
  ) {
    const kind = confirmedKind(intent.kind);
    if (kind === null || reply._tag !== "Ok" || Option.getOrUndefined(cursor) === null) return;
    const { scope } = sent;
    const work = Effect.gen(function* () {
      if (!(yield* Sync.stillCurrent(engine, sent))) return {};
      const storage = yield* open(engine, scope);
      if (storage === null) return {};
      const before = yield* read(engine, scope, storage);
      if (before.entries[kind] === null) return before.entries;
      if (kind === "templates") {
        const current = before.entries.templates;
        if (current === undefined || current === null) return before.entries;
        const body = TemplateOverlay.confirmTemplate(
          current.body,
          reply.body,
          intent.kind === "templates.create",
        );
        if (body === current.body) return before.entries;
        const entries = { ...before.entries, templates: { body, tag: "" } };
        yield* persist(engine, sent, storage, before, entries, cursor).pipe(Effect.ignore);
        return entries;
      }
      const previous = revisionOf(before.entries[kind]?.body);
      const revision = revisionOf(reply.body);
      if (
        Option.isNone(revision) ||
        (Option.isSome(previous) && previous.value.revision >= revision.value.revision)
      )
        return before.entries;
      const tag = kind === "preferences" ? String(revision.value.revision) : "";
      const entries = { ...before.entries, [kind]: { tag, body: reply.body } };
      yield* persist(engine, sent, storage, before, entries, cursor).pipe(Effect.ignore);
      return entries;
    });
    yield* locked(engine, scope, work);
  },
  (effect) => Effect.ignore(effect),
);

const syncWorkspace = (engine: Engine, id: string, maintenance?: "poll" | "repair") =>
  Sync.syncWorkspace(engine, id, maintenance).pipe(Effect.andThen(sync(engine, id)));

// Keep the original dispatch so a session change during a 412 cannot refresh another account.
const refreshConflict = (engine: Engine, sent: Dispatch, storage: ScopeStorage) =>
  locked(engine, sent.scope, refresh(engine, sent, storage)).pipe(Effect.asVoid);

export const Lookups = { refreshConflict, lookup, sync, syncWorkspace, confirmed };
