/**
 * ADR-0014: a browser accessor that throws (Safari's `SecurityError`, a sandboxed iframe) makes
 * that capability absent. It must not fail `LocalLive` at startup or take every route down.
 */

import { describe, expect, test } from "bun:test";
import { WorkspaceId } from "@kvitbit/domain/contract";
import {
  type CoordinationEnvironment,
  coordinationLayer,
  persistenceLayer,
  WEB_NAMESPACE,
} from "@kvitbit/local-adapters/browser";
import { SiteOrigin, withIfNoneMatch } from "@kvitbit/local-adapters/remote";
import { layer as apiLayer, sessionCookie } from "@kvitbit/ui-port/api/transport";
import {
  LocalCoordination,
  LocalPersistence,
  LocalSession,
  LocalStore,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { LocalLayers } from "../../src/local/layers";
import { BASE, CONTACT, contactJson, json, mockFetch, USER, WS } from "./remote/harness";

const workspaceId = WorkspaceId.make(WS);
const scope = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;

/** Reading the property throws, as Safari does for storage in a blocked context. */
const denied = (): never => {
  throw new DOMException("Access is denied for this document.", "SecurityError");
};

const throwingIndexedDb = {
  get indexedDB(): never {
    return denied();
  },
  storage: undefined,
};

const throwingBrowser: CoordinationEnvironment = {
  get locks(): never {
    return denied();
  },
  get channel(): never {
    return denied();
  },
  onLine: () => true,
  get connectivity(): never {
    return denied();
  },
};

describe("a throwing browser accessor degrades the adapter (ADR-0014)", () => {
  test("IndexedDB that throws: open fails StorageUnavailable, so the engine runs network-only", async () => {
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const persistence = yield* LocalPersistence;
        return yield* Effect.flip(persistence.open(scope));
      }).pipe(
        Effect.provide(
          persistenceLayer({ namespace: WEB_NAMESPACE, environment: throwingIndexedDb }),
        ),
      ),
    );
    expect(error._tag).toBe("StorageUnavailable");
  });

  test("Web Locks and BroadcastChannel that throw: locksAvailable is false and notices are silent", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const coordination = yield* LocalCoordination;
        const outcome = yield* coordination.withLock(
          "kvitbit-web:u1:w1",
          { wait: true },
          Effect.succeed("ran"),
        );
        yield* coordination.notify({
          database: "kvitbit-web:u1:w1",
          store: "cache",
          generation: 1,
        });
        return { available: coordination.locksAvailable, outcome };
      }).pipe(
        Effect.provide(
          coordinationLayer({ namespace: WEB_NAMESPACE, environment: throwingBrowser }),
        ),
      ),
    );
    expect(result).toEqual({ available: false, outcome: { _tag: "Unsupported" } });
  });

  test("a BroadcastChannel constructor that throws leaves the tab without notices, not failed", async () => {
    const env: CoordinationEnvironment = {
      locks: undefined,
      channel: () => denied(),
      onLine: () => true,
      connectivity: undefined,
    };
    const seen = await Effect.runPromise(
      Effect.gen(function* () {
        const coordination = yield* LocalCoordination;
        yield* coordination.notify({
          database: "kvitbit-web:u1:w1",
          store: "cache",
          generation: 1,
        });
        return coordination.locksAvailable;
      }).pipe(Effect.provide(coordinationLayer({ namespace: WEB_NAMESPACE, environment: env }))),
    );
    expect(seen).toBe(false);
  });

  test("LocalLive builds over throwing IndexedDB and Web Locks, and a read still reaches the server", async () => {
    const fetch = mockFetch(() => json(200)(contactJson));
    const transport = apiLayer({
      baseUrl: BASE,
      credentials: sessionCookie,
      acceptLanguage: () => "cs",
      transformClient: withIfNoneMatch,
    }).pipe(Layer.provideMerge(FetchHttpClient.layer));
    const live = LocalLayers.live({
      persistence: throwingIndexedDb,
      coordination: throwingBrowser,
    }).pipe(Layer.provide(transport));
    const got = await Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* LocalSession;
        const store = yield* LocalStore;
        yield* session.activate(USER);
        return yield* store.get({ collection: "contacts", workspaceId, id: CONTACT });
      }).pipe(
        Effect.provide(live),
        Effect.provideService(FetchHttpClient.Fetch, fetch.fetch),
        Effect.provideService(SiteOrigin, BASE),
      ),
    );
    expect(got.value).toMatchObject({ id: CONTACT, name: contactJson.name });
    expect(fetch.calls.length).toBeGreaterThan(0);
  });
});
