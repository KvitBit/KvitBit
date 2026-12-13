import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { Router } from "@effect/ui";
import { Html, HtmlServer } from "@effect/ui/html";
import { RateLimited } from "@kvitbit/api-contract";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import type { SiteRequest } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failureOf, sendAuthRequest } from "../../src/app/api";
import { Intent_ } from "../../src/app/intent";
import { defaultPrefs } from "../../src/app/prefs";
import { Message, type Model } from "../../src/app/root";
import { BrowserRoutes } from "../../src/app/routing";
import { fetchSession } from "../../src/app/session";
import { Shell } from "../../src/app/shell.etsx";
import { init, Navigate, update } from "../../src/main.etsx";
import * as Account from "../../src/page/settings/account.etsx";
import { ctxFor, DEMO_USER, signedIn, testRunApi } from "../support";

const path = "/account/danger";
const boot = () =>
  init({ path, today: "2026-12-12", prefs: defaultPrefs("en"), session: signedIn }).model;
const router = Navigate.layer.pipe(
  Layer.provideMerge(Router.static({ routes: BrowserRoutes, url: path })),
);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
const response = (json: Schema.Json) =>
  encodeJson(json).pipe(
    Effect.orDie,
    Effect.map((body) => ({
      status: 200,
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode(body),
    })),
  );

const reload = (model: Model) =>
  update(model, Message.PageIntent({ path: model.path, intent: Intent_.reloadSession() }));

const mockWorkspaces = () =>
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(() => Promise.resolve(Response.json([])), { preconnect: () => undefined }),
  );

afterEach(() => mock.restore());

describe("session boundaries", () => {
  test("a paused shell discards a late reply and checks the current cookie before reactivation", async () => {
    mockWorkspaces();
    let user = { ...DEMO_USER, id: String(DEMO_USER.id) };
    const store = {
      site: () => Effect.suspend(() => response({ user })),
    };
    const program = Effect.gen(function* () {
      yield* sendAuthRequest({ path: "/get-session" });
      const pending = reload(boot()).model;
      user = { ...DEMO_USER, id: "another-user" };
      const paused = update(
        pending,
        Message.GotSyncStatus({
          status: { ...pending.sync.status, needsSession: true },
        }),
      ).model;
      const stale = update(
        paused,
        Message.LoadedSession({ seq: pending.sessionSeq, state: signedIn }),
      );
      expect(stale.commands ?? []).toHaveLength(0);
      const retry = reload(paused);
      const command = retry.commands?.[0];
      if (command?._tag !== "Effect") throw new Error("Missing session reload");
      const reply = yield* command.effect;
      expect(reply).toMatchObject({
        _tag: "LoadedSession",
        state: { _tag: "SignedIn", user: { id: user.id } },
      });
    });
    await Effect.runPromise(
      program.pipe(Effect.provide(Layer.merge(testRunApi({ store }), router))),
    );
  });

  test("magic-link verification replaces the cached anonymous identity", async () => {
    mockWorkspaces();
    let verified = false;
    const store = {
      site: (request: SiteRequest) =>
        Effect.suspend(() => {
          if (Str.includes("/magic-link/verify?")(request.path)) verified = true;
          return response(verified ? { user: DEMO_USER } : null);
        }),
    };
    const program = Effect.gen(function* () {
      const before = yield* fetchSession;
      expect(before._tag).toBe("Anonymous");
      yield* sendAuthRequest({ path: "/magic-link/verify?token=fixture" });
      const after = yield* fetchSession;
      expect(after._tag).toBe("SignedIn");
    });
    await Effect.runPromise(program.pipe(Effect.provide(testRunApi({ store }))));
  });

  test("repeated SPA visits to Sessions share a single identity read", async () => {
    let reads = 0;
    const session = {
      id: "current",
      token: "fixture",
      updatedAt: "2026-05-01T00:00:00Z",
      userAgent: null,
    };
    const store = {
      site: (request: SiteRequest) =>
        Effect.suspend(() => {
          if (request.path === "/api/auth/list-sessions") return response([session]);
          reads += 1;
          return response({ user: DEMO_USER, session });
        }),
    };
    const program = Effect.gen(function* () {
      let model = boot();
      for (let visit = 0; visit < 6; visit++) {
        model = update(model, Message.ChangedUrl({ path: "/account/sessions" })).model;
        if (model.route._tag !== "Account") throw new Error("Expected account route");
        const ctx = ctxFor({ route: model.route, session: model.session });
        const page = Account.init(model.route, ctx);
        const command = page.commands?.[0];
        if (command?._tag !== "Effect") throw new Error("Missing sessions command");
        const reply = yield* command.effect;
        expect(Account.update(page.model, reply, ctx).model.sessions.list._tag).toBe("Loaded");
        model = update(model, Message.ChangedUrl({ path })).model;
      }
    });
    await Effect.runPromise(program.pipe(Effect.provide(testRunApi({ store }))));
    expect(reads).toBe(1);
  });

  test("a throttled background refresh keeps the signed-in header beside the retry action", async () => {
    const current = boot();
    const model = update(
      current,
      Message.LoadedSession({
        seq: current.sessionSeq,
        state: {
          _tag: "Unavailable",
          failure: failureOf(RateLimited.make({ retryAfterSeconds: 12 })),
        },
      }),
    ).model;
    const ctx = ctxFor({ route: model.route, session: model.session, locale: "en" });
    const fixture = Html.component({
      name: "SessionShell",
      model: Schema.Null,
      message: Message,
    }).make({
      init: () => null,
      update: () => null,
      view: (h) =>
        renderActions(h, Shell({ handle: h, model, ctx, send: createSend(Symbol("test")) })),
    });
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(fixture, {}).pipe(Effect.provide(Layer.merge(testRunApi(), router))),
    );
    expect(Str.split(html, "</header>")[0]).toContain('href="/account/profile"');
    expect(html).toContain("Too many attempts. Try again in 12 s.");
  });
});
