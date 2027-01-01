/**
 * Pure React context and hooks for `LocalStore` and `LocalSession` in `apps/mobile`.
 * This module has zero runtime dependency on `@kvitbit/ui-port/api/transport` or
 * `apps/mobile/src/local` so `apps/mobile/src/features/**` cannot transitively reach them
 * (ADR-0014 guarding layer 4).
 */
import {
  type ApiResult,
  err,
  type Remote,
  Remote as RemoteOps,
  UiError,
} from "@kvitbit/ui-port/api";
import type {
  CachedCollection,
  IntentKind,
  LocalChange,
  LocalSessionService,
  LocalStoreService,
  OnlineClient,
  OutboxScope,
  SyncStatus,
  WriteValue,
  Written,
} from "@kvitbit/ui-port/local";
import { retainsStaleConflict } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import type * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import {
  createContext,
  type Dispatch,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { forkMobileEffect, fromMobilePromise } from "./request-intent";

export type ApiCredentials =
  | { readonly _tag: "SessionCookie" }
  | { readonly _tag: "Bearer"; readonly token: string | Redacted.Redacted<string> };

export type ApiCall<A, E> = (api: OnlineClient) => Effect.Effect<A, E, never>;
export type StoreCall<A, E> = (store: LocalStoreService) => Effect.Effect<A, E, never>;
type SessionCall<A, E> = (session: LocalSessionService) => Effect.Effect<A, E, never>;

export interface ApiRunner {
  /** Runs one online-only call through `LocalStore.online` (guarded against queued edits). */
  readonly run: <A, E>(call: ApiCall<A, E>) => Promise<ApiResult<A>>;
  /** Runs one `LocalStore` operation (`list`, `get`, `write`, `snapshot`, `outbox`, ...). */
  readonly store: <A, E>(call: StoreCall<A, E>) => Promise<ApiResult<A>>;
  /** Runs one `LocalSession` operation (`activate`, `signOut`, `onSessionLost`, ...). */
  readonly session: <A, E>(call: SessionCall<A, E>) => Promise<ApiResult<A>>;
  /** Subscribes to commits in this runner's local store. */
  readonly subscribe: (listener: (change: LocalChange) => void) => () => void;
  /** Subscribes to local sync and offline-data completeness state. */
  readonly subscribeStatus: (listener: (status: SyncStatus) => void) => () => void;
  /** Creates a short-lived runner with a different bearer/cookie token (e.g. post-signup invite accept). */
  readonly withToken?: (
    token: string | null,
    userId?: string | null,
  ) => ApiRunner & { readonly dispose: () => Promise<void> };
  readonly origin: string;
  readonly credentials: ApiCredentials;
}

interface EditorWriteScope {
  readonly store: Pick<LocalStoreService, "discard">;
  readonly scope: OutboxScope;
}

// A queued request may already have reached the server. Keep stale rows with dedicated
// recovery. Other editors reload after a synchronous refusal and need an unblocked queue.
export const editorWrite =
  ({ store, scope }: EditorWriteScope) =>
  <K extends IntentKind>(
    written: Written<K>,
  ): Effect.Effect<Extract<Written<K>, { readonly _tag: "Confirmed" | "Queued" }>, UiError> => {
    if (written._tag === "Confirmed" || written._tag === "Queued") return Effect.succeed(written);
    if (written.intent === null || retainsStaleConflict(written)) return Effect.fail(written.error);
    return store.discard(scope, written.intent.id, written.intent.requestKey).pipe(
      Effect.catchIf(
        (discardErr) => discardErr._tag !== "PendingSync",
        (discardErr) => Effect.logWarning("Discarding a rejected local intent failed", discardErr),
      ),
      Effect.andThen(Effect.fail(written.error)),
    );
  };

export const unwrapWritten =
  (context: EditorWriteScope) =>
  <K extends IntentKind>(written: Written<K>): Effect.Effect<WriteValue<K>, UiError> =>
    editorWrite(context)(written).pipe(
      Effect.flatMap((result) => {
        if (result._tag === "Confirmed") return Effect.succeed(result.value);
        return Effect.fail(
          result.intent.state._tag === "NeedsSignIn" ? UiError.signedOut : UiError.offline,
        );
      }),
    );

export const ApiContext = createContext<ApiRunner | null>(null);

export const useApi = (): ApiRunner => {
  const value = Option.fromNullOr(useContext(ApiContext));
  return Option.getOrThrowWith(value, () => new Error("useApi needs an ApiProvider"));
};

export interface RemoteHandle<A> {
  readonly state: Remote<A>;
  readonly reload: () => void;
  /** Replaces the loaded value locally (after a save returned the new view). */
  readonly set: (value: A) => void;
}

export interface StoreRemoteHandle<A, E> extends RemoteHandle<A> {
  /** One read with an explicit request; ordinary reloads keep the configured policy. */
  readonly reloadWith: (call: StoreCall<A, E>) => void;
}

interface WorkspaceApiRead<A, E> {
  readonly call: ApiCall<A, E> | null;
  readonly workspaceId: string;
  readonly collections?: ReadonlyArray<CachedCollection>;
}

interface ApiReadParts<A, E> {
  readonly call: ApiCall<A, E> | null;
  readonly filter: StoreChangeFilter | undefined;
}

const apiReadParts = <A, E>(
  request: ApiCall<A, E> | null | WorkspaceApiRead<A, E>,
): ApiReadParts<A, E> => {
  if (request === null) return { call: null, filter: undefined };
  if (!("workspaceId" in request)) return { call: request, filter: undefined };
  return {
    call: request.call,
    filter: { workspaceId: request.workspaceId, collections: request.collections },
  };
};

const useWorkspaceCacheWatch = (
  enabled: boolean,
  filter: StoreChangeFilter | undefined,
  subscribe: ApiRunner["subscribe"],
  reload: () => void,
) => {
  const filterRef = useRef(filter);
  filterRef.current = filter;
  useEffect(() => {
    if (!enabled) return;
    const onChange = (change: LocalChange) => {
      if (change._tag !== "Cache") return;
      if (!matchesStoreChange(change, filterRef.current)) return;
      reload();
    };
    return subscribe(onChange);
  }, [enabled, subscribe, reload]);
};

export type ForkReloadEffect = <A, E>(effect: Effect.Effect<A, E>) => () => void;

const consumeCall = <Call>(
  call: Call | null,
  overrideCall?: { current: Call | null },
): Call | null => {
  if (overrideCall === undefined) return call;
  const active = overrideCall.current ?? call;
  overrideCall.current = null;
  return active;
};

// A quiet revalidation with an unchanged reply keeps the same state object, so it re-renders
// nothing; explicit reloads still hand screens a fresh value they may wait on.
const settleRead = <A>(current: Remote<A>, next: Remote<A>, quiet: boolean): Remote<A> => {
  if (!quiet || current._tag !== "Ready") return next;
  if (next._tag === "Ready" && Equal.equals(current.value, next.value)) return current;
  // A failed background revalidation keeps the shown value; access loss still clears it.
  if (next._tag === "Failed" && Option.isSome(next.stale)) return current;
  return next;
};

// A confirmed mutation supersedes earlier reads, but never a live access denial.
const applyUnlessSuperseded = <A>({
  result,
  fresh,
  settle,
}: {
  readonly result: ApiResult<A>;
  readonly fresh: boolean;
  readonly settle: (result: ApiResult<A>) => void;
}) => {
  if (fresh || isAccessFailure(result)) settle(result);
};

// Takes the pending quiet flag; a loud read shows `refreshing` while it runs.
const startRead = <A>(
  quiet: { current: boolean } | undefined,
  setState: Dispatch<SetStateAction<Remote<A>>>,
): boolean => {
  const isQuiet = quiet?.current === true;
  if (quiet !== undefined) quiet.current = false;
  if (!isQuiet) setState((current) => RemoteOps.load(current));
  return isQuiet;
};

const useTrackedReadEffect = <A, Call>(input: {
  readonly call: Call | null;
  readonly overrideCall?: { current: Call | null };
  readonly quiet?: { current: boolean };
  readonly fork: ForkReloadEffect;
  readonly read: (call: Call) => Promise<ApiResult<A>>;
  readonly reduce: (current: Remote<A>, result: ApiResult<A>) => Remote<A>;
  readonly setState: Dispatch<SetStateAction<Remote<A>>>;
}) => {
  const { call, overrideCall, quiet, fork, read, reduce, setState } = input;
  const writes = useRef(0);
  useEffect(() => {
    const activeCall = consumeCall(call, overrideCall);
    if (activeCall === null) return;
    const atStart = writes.current;
    const isQuiet = startRead(quiet, setState);
    const settle = (result: ApiResult<A>) =>
      setState((current) => settleRead(current, reduce(current, result), isQuiet));
    return fork(
      fromMobilePromise(() => read(activeCall)).pipe(
        Effect.orElseSucceed(() => err(UiError.offline)),
        Effect.tap((result) =>
          Effect.sync(() =>
            applyUnlessSuperseded({ result, fresh: atStart === writes.current, settle }),
          ),
        ),
      ),
    );
  }, [call, overrideCall, quiet, read, reduce, fork, setState]);
  return useCallback(() => {
    writes.current += 1;
  }, []);
};

export function useReloadSignal(): readonly [ForkReloadEffect, () => void] {
  const [generation, setGeneration] = useState(0);
  const latest = useRef(0);
  const active = useRef<Fiber.Fiber<unknown, unknown> | null>(null);
  const interrupt = useCallback(() => {
    const current = active.current;
    active.current = null;
    if (current !== null) current.interruptUnsafe();
  }, []);
  const reload = useCallback(() => {
    latest.current += 1;
    interrupt();
    setGeneration(latest.current);
  }, [interrupt]);
  const fork = useMemo<ForkReloadEffect>(
    () => (effect) => {
      if (generation !== latest.current) return () => undefined;
      interrupt();
      const fiber = forkMobileEffect(effect);
      active.current = fiber;
      return () => {
        if (active.current === fiber) active.current = null;
        fiber.interruptUnsafe();
      };
    },
    [generation, interrupt],
  );
  return [fork, reload] as const;
}

/**
 * Store and cache changes revalidate quietly; an explicit reload (pull, Retry, conflict Reload)
 * clears a pending quiet flag so the user still sees it load and gets a fresh value.
 */
function useRevalidation(signal: () => void) {
  const quiet = useRef(false);
  const reload = useCallback(() => {
    quiet.current = false;
    signal();
  }, [signal]);
  const revalidate = useCallback(() => {
    quiet.current = true;
    signal();
  }, [signal]);
  return { quiet, reload, revalidate };
}

/**
 * Loads a stable online `call` on mount and when it changes, keeping the stale value while
 * reloading. Pass `null` to stay idle (a missing parameter).
 */
export function useRemote<A, E>(
  request: ApiCall<A, E> | null | WorkspaceApiRead<A, E>,
): RemoteHandle<A> & { readonly confirmWrite: () => void } {
  const { call, filter } = apiReadParts(request);
  const { run, subscribe } = useApi();
  const [state, setState] = useState<Remote<A>>(() =>
    call === null ? RemoteOps.idle : RemoteOps.load(RemoteOps.idle),
  );
  const [fork, signal] = useReloadSignal();
  const watchScope = call !== null && filter?.workspaceId !== undefined;
  const { quiet, reload, revalidate } = useRevalidation(signal);
  useWorkspaceCacheWatch(watchScope, filter, subscribe, revalidate);
  const markWrite = useTrackedReadEffect({
    call,
    quiet,
    fork,
    read: run,
    reduce: remoteFromResult,
    setState,
  });
  const confirmWrite = useCallback(() => {
    markWrite();
    setState((current) => (current._tag === "Ready" ? RemoteOps.ready(current.value) : current));
  }, [markWrite]);
  const set = useCallback(
    (value: A) => {
      confirmWrite();
      setState(RemoteOps.ready(value));
    },
    [confirmWrite],
  );
  return { state, reload, set, confirmWrite };
}

/**
 * Loads a stable `LocalStore` `call` (`list`, `get`, `snapshot`, ...) on mount and when it
 * changes, keeping the stale value while reloading. Pass `null` to stay idle.
 */
export function useStoreRemote<A, E>(call: StoreCall<A, E> | null): StoreRemoteHandle<A, E> {
  return useStoreRemoteInternal(call);
}

// Server-only reads can publish cache changes themselves. Only reload on explicit request.
export function useManualStoreRemote<A, E>(call: StoreCall<A, E>): StoreRemoteHandle<A, E> {
  return useStoreRemoteInternal(call, undefined, "manual");
}

export interface StoreChangeFilter {
  readonly workspaceId: string | undefined;
  readonly collections?: ReadonlyArray<CachedCollection> | undefined;
}

export interface ScopedStoreRemoteRequest<A, E> extends StoreChangeFilter {
  readonly workspaceId: string;
  readonly collections: ReadonlyArray<CachedCollection>;
  readonly call: StoreCall<A, E> | null;
}

export interface StoreChangeWatchRequest {
  readonly enabled?: boolean;
  readonly filter: StoreChangeFilter | undefined;
  readonly onChange: () => void;
}

const clearsRemoteValue = (error: UiError): boolean =>
  error._tag === "Forbidden" || error._tag === "NotFound" || error._tag === "Unauthorized";

const isAccessFailure = <A>(result: ApiResult<A>) =>
  result._tag === "Err" && clearsRemoteValue(result.error);

const remoteFromResult = <A>(current: Remote<A>, result: ApiResult<A>): Remote<A> =>
  result._tag === "Err" && clearsRemoteValue(result.error)
    ? RemoteOps.fail(RemoteOps.idle, result.error)
    : RemoteOps.fromResult(current, result);

const decodeVersioned = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.String, revision: Schema.Int }),
);

const isRegressedRecord = <A>(current: A, incoming: A): boolean => {
  const prev = decodeVersioned(current);
  const next = decodeVersioned(incoming);
  return (
    Option.isSome(prev) &&
    Option.isSome(next) &&
    prev.value.id === next.value.id &&
    next.value.revision < prev.value.revision
  );
};

// A cache-first read after an online mutation can still hold the previous revision while
// sync refetches; keep the newer revision rather than regressing the screen.
const storeRemoteFromResult = <A>(current: Remote<A>, result: ApiResult<A>): Remote<A> => {
  if (result._tag === "Ok") {
    const existing = Option.getOrUndefined(RemoteOps.value(current));
    if (existing !== undefined && isRegressedRecord(existing, result.value)) {
      return RemoteOps.ready(existing);
    }
  }
  return remoteFromResult(current, result);
};

export function useStoreChanges(request: StoreChangeWatchRequest): void {
  const { subscribe } = useApi();
  const filterRef = useRef(request.filter);
  filterRef.current = request.filter;
  const onChangeRef = useRef(request.onChange);
  onChangeRef.current = request.onChange;
  const enabled = request.enabled ?? true;
  useEffect(() => {
    if (!enabled) return;
    return subscribe((change) => {
      if (matchesStoreChange(change, filterRef.current)) onChangeRef.current();
    });
  }, [enabled, subscribe]);
}

export function useScopedStoreRemote<A, E>(
  request: ScopedStoreRemoteRequest<A, E>,
): StoreRemoteHandle<A, E> {
  return useStoreRemoteInternal(request.call, request);
}

function useStoreRemoteInternal<A, E>(
  call: StoreCall<A, E> | null,
  filter?: Pick<ScopedStoreRemoteRequest<A, E>, "workspaceId" | "collections">,
  refresh: "onChange" | "manual" = "onChange",
): StoreRemoteHandle<A, E> {
  const { store } = useApi();
  const overrideCall = useRef<StoreCall<A, E> | null>(null);
  const [state, setState] = useState<Remote<A>>(() =>
    call === null ? RemoteOps.idle : RemoteOps.load(RemoteOps.idle),
  );
  const [fork, signal] = useReloadSignal();
  const { quiet, reload, revalidate } = useRevalidation(signal);
  const reloadWith = useCallback(
    (nextCall: StoreCall<A, E>) => {
      overrideCall.current = nextCall;
      reload();
    },
    [reload],
  );
  useStoreChanges({
    enabled: call !== null && refresh === "onChange",
    filter,
    onChange: revalidate,
  });
  const markWrite = useTrackedReadEffect({
    call,
    overrideCall,
    quiet,
    fork,
    read: store,
    reduce: storeRemoteFromResult,
    setState,
  });
  const set = useCallback(
    (value: A) => {
      markWrite();
      setState(RemoteOps.ready(value));
    },
    [markWrite],
  );
  return { state, reload, reloadWith, set };
}

const touchesCollections = (
  changed: ReadonlyArray<CachedCollection> | undefined,
  watched: ReadonlyArray<CachedCollection> | undefined,
): boolean =>
  watched === undefined ||
  changed === undefined ||
  changed.length === 0 ||
  Arr.some(changed, (collection) => Arr.contains(watched, collection));

// Scoped Outbox notices (ADR-0018) name their collections, like Cache notices; an empty or
// missing list (another tab's notice) still means the whole scope. A read watching no
// collections (`[]`) reads the whole outbox, so every Outbox notice in its scope reaches it.
const matchesStoreChange = (change: LocalChange, filter?: StoreChangeFilter): boolean => {
  const workspaceId = filter?.workspaceId;
  if (
    workspaceId !== undefined &&
    (change.scope._tag !== "Workspace" || change.scope.workspaceId !== workspaceId)
  ) {
    return false;
  }
  const watched = filter?.collections;
  if (change._tag === "Outbox" && watched !== undefined && watched.length === 0) return true;
  return touchesCollections(change.collections, watched);
};
