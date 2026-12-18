/**
 * `LocalCoordination` on Web Locks, BroadcastChannel and the connectivity events (ADR-0014
 * invariant 3). Without Web Locks the client fails closed: `locksAvailable` is false and
 * `withLock` answers `Unsupported`, so no intent is persisted that no tab could drain. The
 * channel carries post-commit notices, never data.
 */

import {
  LocalCoordination,
  type LocalCoordinationShape,
  type LockOutcome,
  type StoreNotice,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { readBrowser } from "./browser";
import type { BrowserNamespace } from "./namespace";

/** The `navigator.locks.request` overload the drainer uses. */
export interface LockRequester {
  readonly request: (
    name: string,
    options: LockOptions,
    callback: (lock: Lock | null) => Promise<void> | undefined,
  ) => Promise<unknown>;
}

export interface NoticeChannel {
  readonly postMessage: (message: StoreNotice) => void;
  readonly addEventListener: (type: "message", listener: (event: MessageEvent) => void) => void;
  readonly removeEventListener: (type: "message", listener: (event: MessageEvent) => void) => void;
  readonly close: () => void;
}

export interface ConnectivityTarget {
  readonly addEventListener: (type: "online", listener: () => void) => void;
  readonly removeEventListener: (type: "online", listener: () => void) => void;
}

/**
 * The browser objects coordination uses; tests pass fakes. Each may throw when read, so `make`
 * reads them through `readBrowser`: a throw means the capability is absent.
 */
export interface CoordinationEnvironment {
  readonly locks: LockRequester | undefined;
  readonly channel: (() => NoticeChannel) | undefined;
  readonly onLine: () => boolean;
  readonly connectivity: ConnectivityTarget | undefined;
}

/** The browser's own objects, read on each access (getters), so a throw reaches `readBrowser`. */
export const browserCoordinationEnvironment = (
  namespace: BrowserNamespace,
): CoordinationEnvironment => ({
  get locks() {
    const navigator: Navigator | undefined = globalThis.navigator;
    return navigator?.locks;
  },
  get channel() {
    const Channel: typeof BroadcastChannel | undefined = globalThis.BroadcastChannel;
    return Channel === undefined ? undefined : () => new Channel(namespace.noticeChannel);
  },
  onLine: () => {
    const navigator: Navigator | undefined = globalThis.navigator;
    return navigator?.onLine ?? true;
  },
  get connectivity() {
    const target: ConnectivityTarget | undefined = globalThis.window;
    return target;
  },
});

const StoreNoticeSchema = Schema.Struct({
  database: Schema.String,
  store: Schema.Literals([
    "cache",
    "sseHealth",
    "accessLost",
    "outbox",
    "session",
    "signedOut",
    "activated",
    "activatedEphemeral",
  ]),
  generation: Schema.Int,
  epoch: Schema.optionalKey(Schema.Int),
  eviction: Schema.optionalKey(Schema.Literals(["quota", "interrupted", "quarantine"])),
});
const decodeNotice = Schema.decodeUnknownOption(StoreNoticeSchema);

/**
 * The release of a granted lock. `granted` stores it synchronously and `withLockOn` runs it
 * from a finalizer outside the interruptible region, so no interruption between the grant and
 * the caller's effect can leak the lock.
 */
interface Held {
  release: (() => void) | null;
  finished: boolean;
}

/**
 * Waits for (or, with `wait: false`, tries) the exclusive lock. The lock stays held until
 * `held.release` runs. An interrupted wait aborts the request; a grant that arrives after the
 * fiber left is released at once.
 */
const acquire = (locks: LockRequester, name: string, wait: boolean, held: Held) =>
  Effect.callback<LockOutcome<void>>((resume, signal) => {
    const options: LockOptions = wait
      ? { mode: "exclusive", signal }
      : { mode: "exclusive", ifAvailable: true };
    const granted = (lock: Lock | null): Promise<void> | undefined => {
      if (lock === null) {
        resume(Effect.succeed({ _tag: "Busy" }));
        return undefined;
      }
      if (signal.aborted || held.finished) return undefined;
      // @effect-diagnostics-next-line newPromise:off -- Web Locks holds the lock until this promise settles.
      return new Promise<void>((release) => {
        held.release = release;
        resume(Effect.succeed({ _tag: "Acquired", value: undefined }));
      });
    };
    // A rejected request (aborted wait, SecurityError) never granted the lock: fail closed.
    locks
      .request(name, options, granted)
      .then(undefined, () => resume(Effect.succeed({ _tag: "Unsupported" })));
  });

const releaseHeld = (held: Held) =>
  Effect.sync(() => {
    held.finished = true;
    held.release?.();
    held.release = null;
  });

/** Runs `effect` while the lock is held; a missing lock passes through. */
const holding =
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  (outcome: LockOutcome<void>): Effect.Effect<LockOutcome<A>, E, R> =>
    outcome._tag === "Acquired"
      ? Effect.map(effect, (value): LockOutcome<A> => ({ _tag: "Acquired", value }))
      : Effect.succeed(outcome);

const withLockOn =
  (locks: LockRequester, namespace: BrowserNamespace) =>
  <A, E, R>(
    database: string,
    options: { readonly wait: boolean },
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<LockOutcome<A>, E, R> =>
    Effect.suspend(() => {
      const held: Held = { release: null, finished: false };
      return Effect.uninterruptibleMask((restore) =>
        restore(acquire(locks, namespace.lockName(database), options.wait, held)).pipe(
          Effect.flatMap(holding(restore(effect))),
          Effect.ensuring(releaseHeld(held)),
        ),
      );
    });

const noticesFrom = (channel: NoticeChannel): Stream.Stream<StoreNotice> =>
  Stream.callback<StoreNotice>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (event: MessageEvent) =>
          Option.map(decodeNotice(event.data), (notice) => Queue.offerUnsafe(queue, notice));
        channel.addEventListener("message", listener);
        return listener;
      }),
      (listener) => Effect.sync(() => channel.removeEventListener("message", listener)),
    ),
  );

const foreground = Stream.callback<boolean>((queue) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const page: Window | undefined = globalThis.window;
      const visible = () => {
        Queue.offerUnsafe(queue, page?.document.visibilityState !== "hidden");
      };
      const hide = () => {
        Queue.offerUnsafe(queue, false);
      };
      page?.addEventListener("pagehide", hide);
      page?.addEventListener("pageshow", visible);
      page?.document.addEventListener("visibilitychange", visible);
      visible();
      return () => {
        page?.removeEventListener("pagehide", hide);
        page?.removeEventListener("pageshow", visible);
        page?.document.removeEventListener("visibilitychange", visible);
      };
    }),
    (remove) => Effect.sync(remove),
  ),
).pipe(Stream.changes);

const reconnectsFrom = (target: ConnectivityTarget): Stream.Stream<void> =>
  Stream.callback<void>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = () => {
          Queue.offerUnsafe(queue, undefined);
        };
        target.addEventListener("online", listener);
        return listener;
      }),
      (listener) => Effect.sync(() => target.removeEventListener("online", listener)),
    ),
  );

const make = Effect.fn("LocalCoordination.browser")(function* (
  namespace: BrowserNamespace,
  environment: CoordinationEnvironment,
) {
  // A throwing Web Locks or BroadcastChannel degrades to the missing-capability path.
  const locks = yield* readBrowser(() => environment.locks);
  const channel = yield* readBrowser(() => environment.channel);
  const connectivity = yield* readBrowser(() => environment.connectivity);
  const notices = yield* noticeBoard(channel);
  const coordination: LocalCoordinationShape = {
    ...locking(locks, namespace),
    ...notices,
    online: Effect.map(
      readBrowser(() => environment.onLine()),
      (online) => online ?? true,
    ),
    foreground,
    reconnects: reconnectsOf(connectivity),
  };
  return coordination;
});

const locking = (
  locks: LockRequester | undefined,
  namespace: BrowserNamespace,
): Pick<LocalCoordinationShape, "locksAvailable" | "withLock"> =>
  locks === undefined
    ? { locksAvailable: false, withLock: () => Effect.succeed({ _tag: "Unsupported" }) }
    : { locksAvailable: true, withLock: withLockOn(locks, namespace) };

/** One channel per layer, closed with it; posting on a closed channel is dropped. */
const noticeBoard = Effect.fn("LocalCoordination.notices")(function* (
  open: (() => NoticeChannel) | undefined,
) {
  const opened =
    open === undefined ? Option.none<NoticeChannel>() : yield* Effect.option(openChannel(open));
  if (Option.isNone(opened)) {
    const silent: Pick<LocalCoordinationShape, "notify" | "notices"> = {
      notify: () => Effect.void,
      notices: Stream.empty,
    };
    return silent;
  }
  const channel = opened.value;
  const board: Pick<LocalCoordinationShape, "notify" | "notices"> = {
    notify: (notice) =>
      Effect.ignore(Effect.try({ try: () => channel.postMessage(notice), catch: () => "closed" })),
    notices: noticesFrom(channel),
  };
  return board;
});

/** A constructor that throws (BroadcastChannel refused by the browser) leaves the tab silent. */
const openChannel = (open: () => NoticeChannel) =>
  Effect.acquireRelease(Effect.try({ try: open, catch: () => "unavailable" }), (channel) =>
    Effect.sync(() => channel.close()),
  );

const reconnectsOf = (target: ConnectivityTarget | undefined): Stream.Stream<void> =>
  target === undefined ? Stream.empty : reconnectsFrom(target);

/** `LocalCoordination` over the given (default: the browser's) Web Locks and channel. */
export const coordinationLayer = ({
  namespace,
  environment,
}: {
  readonly namespace: BrowserNamespace;
  readonly environment?: CoordinationEnvironment | undefined;
}): Layer.Layer<LocalCoordination> =>
  Layer.effect(LocalCoordination)(
    Effect.suspend(() => make(namespace, environment ?? browserCoordinationEnvironment(namespace))),
  );
