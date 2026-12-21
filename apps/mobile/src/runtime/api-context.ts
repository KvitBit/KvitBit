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
        () => Effect.void,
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

const useApiReadEffect = <A, E>(input: {
  readonly call: ApiCall<A, E> | null;
  readonly fork: ForkReloadEffect;
  readonly run: ApiRunner["run"];
  readonly setState: Dispatch<SetStateAction<Remote<A>>>;
}) => {
  const { call, fork, run, setState } = input;
  const writes = useRef(0);
  useEffect(() => {
    if (call === null) return;
    const atStart = writes.current;
    setState((current) => RemoteOps.load(current));
    const update = (result: ApiResult<A>) => {
      // A confirmed mutation supersedes earlier reads, but never a live access denial.
      if (atStart !== writes.current && !isAccessFailure(result)) return;
      setState((current) => remoteFromResult(current, result));
    };
    return fork(
      fromMobilePromise(() => run(call)).pipe(
        Effect.orElseSucceed(() => err(UiError.offline)),
        Effect.tap((result) => Effect.sync(() => update(result))),
      ),
    );
  }, [call, run, fork, setState]);
  return useCallback(() => {
    writes.current += 1;
    setState((current) => (current._tag === "Ready" ? RemoteOps.ready(current.value) : current));
  }, [setState]);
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
  const [fork, reload] = useReloadSignal();
  const watchScope = call !== null && filter?.workspaceId !== undefined;
  useWorkspaceCacheWatch(watchScope, filter, subscribe, reload);
  const confirmWrite = useApiReadEffect({ call, fork, run, setState });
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

const useStoreReadEffect = <A, E>(input: {
  readonly call: StoreCall<A, E> | null;
  readonly overrideCall: { current: StoreCall<A, E> | null };
  readonly fork: ForkReloadEffect;
  readonly store: ApiRunner["store"];
  readonly setState: Dispatch<SetStateAction<Remote<A>>>;
}) => {
  const { call, overrideCall, fork, store, setState } = input;
  const writes = useRef(0);
  useEffect(() => {
    const activeCall = overrideCall.current ?? call;
    overrideCall.current = null;
    if (activeCall === null) return;
    const atStart = writes.current;
    setState((s) => RemoteOps.load(s));
    const apply = (result: ApiResult<A>) => {
      if (atStart !== writes.current && !isAccessFailure(result)) return;
      setState((s) => storeRemoteFromResult(s, result));
    };
    return fork(
      fromMobilePromise(() => store(activeCall)).pipe(
        Effect.orElseSucceed(() => err(UiError.offline)),
        Effect.tap((result) => Effect.sync(() => apply(result))),
      ),
    );
  }, [call, overrideCall, store, fork, setState]);
  return useCallback(
    (value: A) => {
      writes.current += 1;
      setState(RemoteOps.ready(value));
    },
    [setState],
  );
};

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
  const [fork, reload] = useReloadSignal();
  const reloadWith = useCallback(
    (nextCall: StoreCall<A, E>) => {
      overrideCall.current = nextCall;
      reload();
    },
    [reload],
  );
  useStoreChanges({ enabled: call !== null && refresh === "onChange", filter, onChange: reload });
  const set = useStoreReadEffect({ call, overrideCall, fork, store, setState });
  return { state, reload, reloadWith, set };
}

const matchesStoreChange = (change: LocalChange, filter?: StoreChangeFilter): boolean => {
  const collections = filter?.collections;
  const workspaceId = filter?.workspaceId;
  if (
    workspaceId !== undefined &&
    (change.scope._tag !== "Workspace" || change.scope.workspaceId !== workspaceId)
  ) {
    return false;
  }
  if (
    change._tag === "Cache" &&
    collections !== undefined &&
    change.collections.length > 0 &&
    !Arr.some(change.collections, (collection) => Arr.contains(collections, collection))
  ) {
    return false;
  }
  return true;
};
