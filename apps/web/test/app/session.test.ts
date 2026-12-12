import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { RateLimited } from "@kvitbit/api-contract";
import { WorkspaceId, WorkspaceSlug } from "@kvitbit/domain";
import type { SiteRequest } from "@kvitbit/ui-port/local";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { failureOf, sendAuthRequest } from "../../src/app/api";
import { defaultPrefs } from "../../src/app/prefs";
import { Message } from "../../src/app/root";
import { fetchSession, SessionState } from "../../src/app/session";
import { init, update } from "../../src/main.etsx";
import { mainText, renderPath } from "../support";
import { testLocalStore } from "../support/local-store";

const USER = { id: "u1", email: "ada@example.com", name: "Ada", emailVerified: true };

const sessionFrom = (body: {
  readonly user: typeof USER;
  readonly sharedDevice?: unknown;
}): Promise<SessionState> => {
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (input: Parameters<typeof fetch>[0]) =>
        Promise.resolve(
          new URL(String(input)).pathname === "/api/auth/get-session"
            ? Response.json(body)
            : Response.json([]),
        ),
      { preconnect: () => undefined },
    ),
  );
  return Effect.runPromise(fetchSession.pipe(Effect.provide(testLocalStore())));
};

const sharedDeviceOf = (state: SessionState) =>
  state._tag === "SignedIn" ? state.sharedDevice : `not signed in: ${state._tag}`;

afterEach(() => {
  mock.restore();
});

describe("session: shared device", () => {
  test("get-session's top-level sharedDevice reaches the signed-in state", async () => {
    expect(sharedDeviceOf(await sessionFrom({ user: USER, sharedDevice: true }))).toBe(true);
  });

  test("an absent or malformed flag is a kept-offline session, still signed in", async () => {
    expect(sharedDeviceOf(await sessionFrom({ user: USER }))).toBe(false);
    expect(sharedDeviceOf(await sessionFrom({ user: USER, sharedDevice: "yes" }))).toBe(false);
    expect(sharedDeviceOf(await sessionFrom({ user: USER, sharedDevice: false }))).toBe(false);
  });

  test("the server-rendered session state keeps the flag through hydration", () => {
    const hydrated = (extra: { readonly sharedDevice?: boolean }) =>
      Effect.runSync(
        Schema.decodeEffect(SessionState)({
          _tag: "SignedIn",
          user: { ...USER, feedbackEnabled: false },
          workspaces: [],
          ...extra,
        }),
      );
    expect(sharedDeviceOf(hydrated({ sharedDevice: true }))).toBe(true);
    expect(sharedDeviceOf(hydrated({}))).toBeUndefined();
  });
});

const WORKSPACE = {
  id: WorkspaceId.make("01950000-0000-7000-8000-000000000001"),
  slug: WorkspaceSlug.make("novak-design"),
  name: "Novák Design",
  role: "owner" as const,
  memberCount: 1,
  taxRegime: "vat_payer" as const,
  closed: false,
};

const SIGNED_IN: SessionState = {
  _tag: "SignedIn",
  user: { ...USER, feedbackEnabled: false },
  workspaces: [WORKSPACE],
};

const rateLimitedSession = (retryAfterSeconds = 30): SessionState => ({
  _tag: "Unavailable",
  failure: failureOf(RateLimited.make({ retryAfterSeconds })),
});

describe("session: get-session caching, deduplication, and 429 handling", () => {
  test("deduplicates concurrent calls and caches successful get-session across repeated reads", async () => {
    let getSessionCalls = 0;
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (input: Parameters<typeof fetch>[0]) => {
          const path = new URL(String(input)).pathname;
          if (path === "/api/auth/get-session") {
            getSessionCalls += 1;
            return Promise.resolve(Response.json({ user: USER }));
          }
          return Promise.resolve(Response.json([]));
        },
        { preconnect: () => undefined },
      ),
    );
    const layer = testLocalStore();
    const program = Effect.gen(function* () {
      const concurrent = yield* Effect.all([fetchSession, fetchSession, fetchSession], {
        concurrency: "unbounded",
      });
      for (const state of concurrent) expect(state._tag).toBe("SignedIn");
      for (let i = 0; i < 10; i++) {
        const state = yield* fetchSession;
        expect(state._tag).toBe("SignedIn");
      }
      // A POST auth mutation invalidates the cached get-session.
      yield* sendAuthRequest({ method: "POST", path: "/sign-out", body: {} });
      const afterPost = yield* fetchSession;
      expect(afterPost._tag).toBe("SignedIn");
    });
    await Effect.runPromise(program.pipe(Effect.provide(layer)));
    expect(getSessionCalls).toBe(2);
  });

  test("a session read finishing after sign-out cannot repopulate the cache", async () => {
    const program = Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let reads = 0;
      const response = (body: string) => ({
        status: 200,
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode(body),
      });
      const layer = testLocalStore({
        site: Effect.fn(function* (request: SiteRequest) {
          if (request.method === "POST") return response("{}");
          reads += 1;
          if (reads > 1) return response("null");
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return response(JSON.stringify({ user: USER }));
        }),
      });
      yield* Effect.gen(function* () {
        const get = sendAuthRequest({ path: "/get-session" });
        const old = yield* Effect.forkChild(get);
        yield* Deferred.await(started);
        yield* sendAuthRequest({ method: "POST", path: "/sign-out", body: {} });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(old);
        const afterSignOut = yield* get;
        expect(afterSignOut).toBeNull();
      }).pipe(Effect.provide(layer));
    });
    await Effect.runPromise(program);
  });

  test("a malformed 429 body still uses the rate-limit header", async () => {
    const layer = testLocalStore({
      site: () =>
        Effect.succeed({
          status: 429,
          headers: { "content-type": "application/json", "x-retry-after": "9" },
          body: new Uint8Array(),
        }),
    });
    expect(await Effect.runPromise(fetchSession.pipe(Effect.provide(layer)))).toEqual(
      rateLimitedSession(9),
    );
  });

  test("maps 429 from get-session to Unavailable(RateLimited) with Retry-After and never caches it", async () => {
    let attempts = 0;
    spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (input: Parameters<typeof fetch>[0]) => {
          const path = new URL(String(input)).pathname;
          if (path === "/api/auth/get-session") {
            attempts += 1;
            if (attempts === 1) {
              return Promise.resolve(
                Response.json(
                  { message: "Too many requests" },
                  { status: 429, headers: { "retry-after": "15" } },
                ),
              );
            }
            return Promise.resolve(Response.json({ user: USER }));
          }
          return Promise.resolve(Response.json([]));
        },
        { preconnect: () => undefined },
      ),
    );
    const layer = testLocalStore();
    const [first, second] = await Effect.runPromise(
      Effect.all([fetchSession, fetchSession], { concurrency: 1 }).pipe(Effect.provide(layer)),
    );
    expect(first).toMatchObject({
      _tag: "Unavailable",
      failure: {
        tag: "RateLimited",
        retryable: true,
        text: { key: "error.rateLimited", params: { seconds: 15 } },
      },
    });
    expect(second._tag).toBe("SignedIn");
    expect(attempts).toBe(2);
  });

  test("preserves an active SignedIn session and route on 429 and clears notice on retry", () => {
    const boot = init({
      path: "/w/novak-design/settings/danger-zone",
      today: "2026-12-09",
      prefs: defaultPrefs(),
      session: SIGNED_IN,
    });
    const after429 = update(
      {
        ...boot.model,
        sync: { ...boot.model.sync, status: { ...boot.model.sync.status, needsSession: true } },
      },
      Message.LoadedSession({ state: rateLimitedSession(20), seq: boot.model.sessionSeq }),
    );
    expect(after429.commands ?? []).toHaveLength(0);
    expect(after429.model.session._tag).toBe("SignedIn");
    expect(after429.model.path).toBe("/w/novak-design/settings/danger-zone");
    expect(after429.model.sessionNotice?.tag).toBe("RateLimited");

    const retrying = update(after429.model, Message.ClickedRetrySession());
    expect(retrying.model.session._tag).toBe("SignedIn");
    expect(retrying.model.sessionNotice).toBeNull();
    expect(retrying.commands?.length ?? 0).toBeGreaterThan(0);

    const recovered = update(
      retrying.model,
      Message.LoadedSession({ state: SIGNED_IN, seq: retrying.model.sessionSeq }),
    );
    expect(recovered.model.session._tag).toBe("SignedIn");
    expect(recovered.model.sessionNotice).toBeNull();
    expect(recovered.model.path).toBe("/w/novak-design/settings/danger-zone");
  });

  test.each(["/w/novak-design/settings/dangerZone", "/account/sessions", "/sign-in"])(
    "renders the rate limit and retry action on %s",
    async (path) => {
      const { html } = await renderPath(path, { locale: "en", session: rateLimitedSession(17) });
      const content = mainText(html);
      expect(content).toContain("Too many attempts. Try again in 17 s.");
      expect(content).toContain("Try again in 17 s. Try again");
      expect(content).not.toContain("Page not found");
    },
  );

  test("deep-link reload hitting 429 keeps route context and restores cleanly on retry", () => {
    const paths = [
      "/w/novak-design/settings/danger-zone",
      "/w/novak-design/settings/dangerZone",
      "/account/danger",
      "/account/security",
      "/account/sessions",
    ];
    for (const path of paths) {
      const boot = init({
        path,
        today: "2026-12-09",
        prefs: defaultPrefs(),
        session: { _tag: "Unknown" },
      });
      const hit429 = update(
        boot.model,
        Message.LoadedSession({ state: rateLimitedSession(30), seq: boot.model.sessionSeq }),
      );
      expect(hit429.model.session._tag).toBe("Unavailable");
      expect(hit429.model.path).toBe(path);
      expect(hit429.model.pendingNav).toEqual({ _tag: "Path", path, replace: true });
      expect(hit429.model.waitingForSession).toBe(false);

      const retry = update(hit429.model, Message.ClickedRetrySession());
      expect(retry.model.waitingForSession).toBe(true);
      expect(retry.commands?.length ?? 0).toBeGreaterThan(0);

      const restored = update(
        retry.model,
        Message.LoadedSession({ state: SIGNED_IN, seq: retry.model.sessionSeq }),
      );
      expect(restored.model.session._tag).toBe("SignedIn");
      expect(restored.model.path).toBe(path);
      expect(restored.model.route._tag).not.toBe("Error");
      expect(restored.model.pendingNav).toBeNull();
      expect(restored.model.waitingForSession).toBe(false);
    }
  });

  test("/sign-in hitting 429 allows retry without dropping the route", () => {
    const boot = init({
      path: "/sign-in",
      today: "2026-12-09",
      prefs: defaultPrefs(),
      session: { _tag: "Unknown" },
    });
    const hit429 = update(
      boot.model,
      Message.LoadedSession({ state: rateLimitedSession(10), seq: boot.model.sessionSeq }),
    );
    expect(hit429.model.session._tag).toBe("Unavailable");
    expect(hit429.model.path).toBe("/sign-in");
    expect(hit429.model.waitingForSession).toBe(false);

    const retry = update(hit429.model, Message.ClickedRetrySession());
    expect(retry.commands?.length ?? 0).toBeGreaterThan(0);
  });
});
