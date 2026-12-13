import { expect, test } from "bun:test";
import type { AccountPreferences, WorkspaceLookups } from "@kvitbit/api-contract";
import {
  BankAccountId,
  ContactId,
  NumberingSeriesId,
  TemplateView,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { UiError } from "../../src/api/errors";
import {
  CachePlanner,
  emptyCache,
  LocalEngine,
  type LocalRemoteShape,
  pendingDraftInput,
  TemplateConflicts,
} from "../../src/local";
import { Fake, run, setup, USER, WS, WS2 } from "./support";

const preferences = (revision: number): AccountPreferences => ({
  locale: revision === 1 ? "en" : "cs",
  revision,
  resolvedTheme: null,
  theme: {
    mode: "system",
    style: "elegant",
    contrast: "standard",
    dynamicColor: true,
    source: null,
  },
});
const denied = { _tag: "Denied" } as const;
const template = TemplateView.make({ id: WS2, name: "Saved", revision: 1, schedule: null });
const request = { kind: "templates", workspaceId: WS } as const;
const fixture = Effect.gen(function* () {
  const { tab, server, origin, clock } = yield* setup();
  const state = {
    revision: 1,
    current: Option.none<TemplateView>(),
    denied: Boolean(false),
    profiles: Arr.empty<string | undefined>(),
    calls: 0,
    tags: Arr.empty<string | undefined>(),
    delay: Effect.void,
  };
  const remote: LocalRemoteShape = {
    ...tab.engine.remote,
    preferences: Effect.suspend(() =>
      server.up ? Effect.succeed(preferences(state.revision)) : Effect.fail(UiError.offline),
    ),
    lookups: (id, tags) =>
      Effect.gen(function* () {
        state.calls++;
        if (!server.up) return yield* Effect.fail(UiError.offline);
        state.tags.push(tags.templates);
        state.profiles.push(tags.taxProfile);
        const tag = String(state.revision);
        const templates: WorkspaceLookups["templates"] = state.denied
          ? denied
          : tags.templates === tag
            ? { _tag: "Current" }
            : {
                _tag: "Fresh",
                tag,
                value:
                  id === WS
                    ? state.revision === 1
                      ? [template]
                      : Option.toArray(state.current)
                    : [],
              };
        yield* state.delay;
        return {
          taxDefaults: denied,
          taxProfile:
            tags.taxProfile === undefined
              ? undefined
              : state.denied
                ? denied
                : {
                    _tag: "Fresh" as const,
                    tag: "profile",
                    value: { profile: { firstName: "Test" }, revision: 1, updatedAt: null },
                  },
          workspace: denied,
          series: denied,
          bankAccounts: denied,
          branding: denied,
          templates,
        };
      }),
  };
  const engine = { ...tab.engine, remote };
  return {
    server,
    origin,
    clock,
    state,
    engine,
    session: LocalEngine.makeSession(engine),
    store: LocalEngine.makeStore(engine),
  };
});

test("sync warms saved templates and user preferences, then reconciles another client's deletion even on a feed 304", () =>
  run(
    Effect.gen(function* () {
      const { engine, server, state, session, store } = yield* fixture;
      yield* session.sync(WS);
      yield* session.sync(WS);
      server.up = false;
      const saved = yield* store.lookup(request);
      expect(saved).toEqual([template]);
      const before = yield* store.lookup({ kind: "preferences" });
      expect(before).toEqual(preferences(1));
      expect(state.calls).toBe(2);
      expect((yield* Effect.flip(store.lookup({ ...request, policy: "serverOnly" })))._tag).toBe(
        "Offline",
      );
      const fallback = yield* store.lookup({ ...request, policy: "networkFirst" });
      expect(fallback).toEqual([template]);
      expect((yield* Effect.flip(store.lookup({ ...request, workspaceId: WS2 })))._tag).toBe(
        "Offline",
      );
      server.up = true;
      state.revision = 2;
      yield* LocalEngine.tick(engine);
      expect(state.tags).toEqual([undefined, "1", "1"]);
      server.up = false;
      const afterDelete = yield* store.lookup(request);
      expect(afterDelete).toEqual([]);
      const updated = yield* store.lookup({ kind: "preferences" });
      expect(updated).toEqual(preferences(2));
    }),
  ));

test("downgrade erases denied bodies and tags, while account preferences survive", () =>
  run(
    Effect.gen(function* () {
      const { engine, server, state, session, store } = yield* fixture;
      yield* session.sync(WS);
      state.denied = true;
      yield* session.sync(WS);
      server.up = false;
      expect((yield* Effect.flip(store.lookup(request)))._tag).toBe("Forbidden");
      const account = yield* store.lookup({ kind: "preferences" });
      expect(account).toEqual(preferences(1));
      const storage = yield* engine.persistence.open({
        _tag: "Workspace",
        workspaceId: WS,
        userId: USER,
      });
      const cached = yield* storage.readRecord("lookups", "v1");
      const row = Option.getOrThrow(cached);
      expect(row.body).toMatchObject({ templates: null });
      server.up = true;
      state.denied = false;
      yield* session.sync(WS);
      expect(state.tags.at(-1)).toBeUndefined();
      const restored = yield* store.lookup(request);
      expect(restored).toEqual([template]);
    }),
  ));

test("shared device reads bypass storage and lost sessions reject delayed lookups", () =>
  run(
    Effect.gen(function* () {
      const { engine, state, session, store } = yield* fixture;
      yield* session.sync(WS);
      const started = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      state.delay = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(resume)),
      );
      const fiber = yield* store
        .lookup({ ...request, policy: "serverOnly" })
        .pipe(Effect.flip, Effect.forkChild);
      yield* Deferred.await(started);
      yield* session.onSessionLost;
      yield* Deferred.succeed(resume, undefined);
      expect((yield* Fiber.join(fiber))._tag).toBe("Unauthorized");
      yield* session.activate(USER, { ephemeral: true });
      const online = yield* store.lookup(request);
      expect(online).toEqual([template]);
      const sharedPreferences = yield* store.lookup({ kind: "preferences" });
      expect(sharedPreferences).toEqual(preferences(1));
      for (const scope of yield* engine.persistence.scopes) {
        const storage = yield* engine.persistence.open(scope);
        const row = yield* storage.readRecord("lookups", "v1");
        expect(Option.isNone(row)).toBe(true);
      }
    }),
  ));

test("the full taxpayer profile needs an explicit read and is erased on downgrade", () =>
  run(
    Effect.gen(function* () {
      const { state, store, server, session, engine } = yield* fixture;
      const profile = { kind: "taxProfile", workspaceId: WS } as const;
      yield* session.sync(WS);
      expect(state.profiles).toEqual([undefined]);
      const first = yield* store.lookup(profile);
      expect(first.profile?.firstName).toBe("Test");
      server.up = false;
      const cached = yield* store.lookup(profile);
      expect(cached).toEqual(first);
      server.up = true;
      state.denied = true;
      yield* session.sync(WS);
      expect(state.profiles).toEqual([undefined, "", "profile"]);
      server.up = false;
      const deniedProfile = yield* Effect.flip(store.lookup(profile));
      expect(deniedProfile).toMatchObject({ _tag: "Forbidden", action: "workspace.settings" });
      const storage = yield* engine.persistence.open({
        _tag: "Workspace",
        workspaceId: WS,
        userId: USER,
      });
      const row = yield* storage.readRecord("lookups", "v1");
      expect(Option.getOrThrow(row).body).toMatchObject({ taxProfile: null });
    }),
  ));

test("confirmed preference edits can be read offline without another pull", () =>
  run(
    Effect.gen(function* () {
      const { store, server, session } = yield* fixture;
      yield* session.sync(WS);
      server.next.push({
        _tag: "Ok",
        id: USER,
        revision: 2,
        body: {
          ...preferences(2),
          theme: {
            mode: "system",
            style: "elegant",
            contrast: "standard",
            dynamicColor: true,
            source: null,
          },
          resolvedTheme: null,
        },
      });
      const written = yield* store.write("account.updatePreferences", {
        expectedRevision: 1,
        payload: { locale: "cs" },
      });
      expect(written._tag).toBe("Confirmed");
      server.up = false;
      const cached = yield* store.lookup({ kind: "preferences" });
      expect(cached).toEqual(preferences(2));
    }),
  ));

test("reopening an offline draft keeps saved lookup selections and chained edits without issuing", () =>
  run(
    Effect.gen(function* () {
      const { store, server } = yield* fixture;
      server.up = false;
      const payload = {
        kind: "invoice" as const,
        contact: ContactId.make(WS),
        series: NumberingSeriesId.make(WS),
        bankAccount: BankAccountId.make(WS2),
        lines: [{ description: "draft" }] as const,
      };
      const created = yield* store.write("documents.createDraft", { workspaceId: WS, payload });
      if (created._tag !== "Queued") throw new Error("expected offline create");
      const id = created.intent.id;
      const target = {
        workspaceId: WS,
        documentId: { pendingIntentId: id },
        expectedRevision: null,
      };
      yield* store.write("documents.editDraft", { ...target, payload: { note: "edit" } });
      const scope = { _tag: "Workspace", workspaceId: WS } as const;
      const rows = yield* store.outbox(scope);
      const reopened = Option.getOrThrow(pendingDraftInput(rows, id));
      expect(reopened).toEqual({ ...payload, note: "edit" });
      expect(Option.isNone(pendingDraftInput(rows, "unrelated"))).toBe(true);
      yield* store.write("documents.discardDraft", target);
      const discarded = yield* store.outbox(scope);
      expect(Option.isNone(pendingDraftInput(discarded, id))).toBe(true);
    }),
  ));

test("concurrent lookup commits without locks cannot restore a revoked field", () => {
  const revoked = CachePlanner.planRecord("lookups", "v1", 1, { templates: null }, 1);
  const stale = CachePlanner.planRecord(
    "lookups",
    "v1",
    1,
    { templates: { tag: "old", body: [] } },
    2,
  );
  const first = CachePlanner.applyCachePlan(emptyCache, revoked);
  const next = CachePlanner.applyCachePlan(first, stale);
  expect(next.records.get("lookups/v1")).toMatchObject({ stale: true, body: null });
});

const templateScope = { _tag: "Workspace", workspaceId: WS } as const;
const target = { workspaceId: WS, templateId: WS2, expectedRevision: 1 };
const edit = (name: string) => ({
  ...target,
  payload: {
    name,
    kind: "invoice" as const,
    contact: ContactId.make(WS),
    lines: [{ description: "Work" }] as const,
  },
});
test("offline template edits survive restart, overlay only the local lookup and chain confirmed revisions", () =>
  run(
    Effect.gen(function* () {
      const { session, store, server, origin, clock } = yield* fixture;
      yield* session.sync(WS);
      server.up = false;
      yield* store.write("templates.update", edit("First"));
      yield* store.write("templates.update", edit("Last"));
      const restarted = yield* Fake.openTab(origin, server, clock);
      yield* restarted.session.activate(USER);
      const pending = yield* restarted.store.lookup(request);
      expect(pending).toMatchObject([{ name: "Last", revision: 1 }]);
      server.up = true;
      yield* clock.advance(60000);
      for (const [name, revision] of [
        ["First", 2],
        ["Last", 3],
      ] as const)
        server.next.push({
          _tag: "Ok",
          id: WS2,
          revision,
          body: { name, revision, id: WS2, schedule: null },
        });
      yield* LocalEngine.drainAll(restarted.engine);
      expect(Arr.map(Arr.takeRight(server.sent, 2), (i) => i.expectedRevision)).toEqual([1, 2]);
      const remaining = yield* restarted.store.outbox(templateScope);
      expect(remaining).toEqual([]);
      const confirmed = yield* restarted.store.lookup(request);
      expect(confirmed).toMatchObject([{ name: "Last", revision: 3 }]);
    }),
  ));

test("a concurrent schedule change stops removal, and discard leaves confirmed data intact", () =>
  run(
    Effect.gen(function* () {
      const { session, store, server } = yield* fixture;
      yield* session.sync(WS);
      server.next.push({ _tag: "Http", status: 412, code: null, lostWorkspace: false });
      const written = yield* store.write("templates.removeSchedule", target);
      if (written._tag !== "Stale") throw new Error("expected conflict");
      yield* store.resolve(templateScope, written.intent.id, null);
      expect((yield* store.outbox(templateScope))[0]?.state._tag).toBe("Stale");
      yield* store.discard(templateScope, written.intent.id);
      const remaining = yield* store.outbox(templateScope);
      expect(remaining).toEqual([]);
      const confirmed = yield* store.lookup(request);
      expect(confirmed).toEqual([template]);
    }),
  ));

test("workspace revocation blocks queued template writes and wipes the overlay", () =>
  run(
    Effect.gen(function* () {
      const { session, store, server } = yield* fixture;
      yield* session.sync(WS);
      server.next.push({ _tag: "Http", status: 404, code: null, lostWorkspace: true });
      yield* store.write("templates.update", edit("Offline"));
      expect((yield* store.outbox(templateScope))[0]?.state._tag).toBe("Blocked");
      expect((yield* Effect.flip(store.lookup(request)))._tag).toBe("Forbidden");
    }),
  ));

test("a pending template fences scheduling, issuance and archive only in its workspace", () =>
  run(
    Effect.gen(function* () {
      const { engine, store, server } = yield* fixture;
      server.up = false;
      yield* store.write("templates.update", edit("Waiting"));
      for (const endpoint of ["setSchedule", "resume", "use", "archive"]) {
        const guard = (workspaceId: string) =>
          LocalEngine.guard(engine, {
            group: "templates",
            endpoint,
            method: endpoint === "setSchedule" ? "PUT" : "POST",
            request: { params: { workspaceId, templateId: WS2 } },
          });
        const failure = yield* Effect.flip(guard(WS));
        expect(failure._tag).toBe("PendingSync");
        yield* guard(WS2);
      }
    }),
  ));

test("a revisionless acknowledgement drains in account scope after a lost response", () =>
  run(
    Effect.gen(function* () {
      const { engine, store, server, clock } = yield* fixture;
      server.up = false;
      const queued = yield* store.write("notifications.markRead", { id: WS2 });
      expect(queued._tag).toBe("Queued");
      server.up = true;
      yield* clock.advance(60000);
      server.next.push({ _tag: "Ok", id: USER, revision: null, body: null });
      yield* LocalEngine.drainAll(engine);
      const remaining = yield* store.outbox({ _tag: "Account" });
      expect(remaining).toEqual([]);
      expect(Arr.map(server.sent, (i) => i.payload)).toEqual([WS2, WS2]);
    }),
  ));

test("a rejected template update fetches the latest server record", () =>
  run(
    Effect.gen(function* () {
      const { session, store, state, server, engine, clock } = yield* fixture;
      yield* session.sync(WS);
      server.up = false;
      const queued = yield* store.write("templates.update", edit("My offline edit"));
      expect(queued._tag).toBe("Queued");
      state.current = Option.some(
        TemplateView.make({ ...template, revision: 2, name: "Another device" }),
      );
      state.revision = 2;
      server.up = true;
      yield* clock.advance(60000);
      server.next.push({ _tag: "Http", status: 412, code: null, lostWorkspace: false });
      yield* LocalEngine.drainAll(engine);
      const [stale] = yield* store.outbox(templateScope);
      expect(stale).toMatchObject({
        state: { _tag: "Stale" },
        payload: { name: "My offline edit" },
      });
      const cached = yield* store.lookup(request);
      expect(cached).toMatchObject([{ revision: 2, name: "Another device" }]);
      if (stale === undefined) return yield* Effect.die("Missing conflict");
      const fresh = yield* TemplateConflicts.read(store, WS);
      expect(TemplateConflicts.compare(stale, fresh)).toMatchObject({
        revision: 2,
        canRetry: true,
      });
      const attached = [{ ...template, schedule: { pausedReason: null } }];
      expect(TemplateConflicts.compare(stale, attached)?.canRetry).toBe(false);
      const removal = { ...stale, kind: "templates.removeSchedule" } as const;
      expect(TemplateConflicts.compare(removal, attached)).toMatchObject({
        attempted: null,
        canRetry: true,
      });
      expect(TemplateConflicts.compare(removal, fresh)?.canRetry).toBe(false);
      state.denied = true;
      const revoked = yield* TemplateConflicts.read(store, WS);
      expect(TemplateConflicts.compare(stale, revoked)).toBeUndefined();
    }),
  ));
