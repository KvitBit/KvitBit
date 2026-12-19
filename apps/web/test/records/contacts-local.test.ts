import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { HtmlServer } from "@effect/ui/html";
import { PreconditionFailed } from "@kvitbit/api-contract";
import { ContactId, NotFound } from "@kvitbit/domain";
import { Api } from "@kvitbit/ui-port";
import type {
  CachedCollection,
  Intent,
  Listed,
  ListRequest,
  LocalStoreService,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { PageCommand } from "../../src/app/commands";
import type { ReviewAction } from "../../src/app/edit-review";
import { definePage } from "../../src/app/page";
import { pendingEdit } from "../../src/app/pending";
import * as Contacts from "../../src/page/records/contacts";
import { normalizeContact } from "../../src/page/records/shared";
import { ctxFor, DEMO_USER, DEMO_WORKSPACE, testLocalStore, WS } from "../support";
import { testRunApi } from "../support/local-store";

const CONTACT_ID = ContactId.make("0193a000-0000-7000-8000-000000000201");
const CONTACT_VIEW = {
  id: CONTACT_ID,
  roles: ["customer" as const] as const,
  name: "Nordic Craft s.r.o.",
  ico: null,
  dic: null,
  legalForm: null,
  address: { street: null, city: null, postalCode: null, country: "CZ" },
  billingEmails: [] as const,
  phone: null,
  note: null,
  registryFetchedAt: null,
  defaults: {},
  archived: false,
  revision: 3,
};

const intentOf = (targetId: string | null, stale = false): Intent => ({
  id: `intent-${targetId ?? "new"}`,
  kind: targetId === null ? "contacts.create" : "contacts.update",
  scope: { _tag: "Workspace", userId: "user", workspaceId: "0193a000-0000-7000-8000-000000000001" },
  aggregate: `contact:${targetId ?? "new"}`,
  target: targetId === null ? null : { _tag: "Server", id: targetId },
  requestKey: "request-key-1",
  expectedRevision: targetId === null ? null : 3,
  payload: {},
  attempts: 0,
  firstSentAt: null,
  createdAt: 0,
  seq: 0,
  state: stale ? { _tag: "Stale", reason: "revisionChanged" } : { _tag: "Queued" },
});

const DOC_ID = "0193a000-0000-7000-8000-000000000301";
const draftEdit: Intent = {
  ...intentOf(DOC_ID),
  id: "intent-draft",
  kind: "documents.editDraft",
  aggregate: `document:${DOC_ID}`,
};

const detailRoute: Contacts.Route = {
  _tag: "Contact",
  ws: WS,
  id: ContactId.make(CONTACT_ID),
  mode: "view",
};

/** Renders the contacts page with `model` as its state. */
const render = (model: Contacts.Model, ctx: ReturnType<typeof ctxFor>) =>
  Effect.runPromise(
    HtmlServer.renderToHtml(
      definePage("ContactsFixture", { ...Contacts, init: () => ({ model }) }),
      ctx,
    ).pipe(Effect.provide(testRunApi())),
  );

const run = <M>(command: PageCommand<M> | undefined, store: Partial<LocalStoreService> = {}) => {
  if (command?._tag !== "Effect") throw new Error("Expected a page effect command");
  return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi({ store }))));
};

const sent: Array<Request> = [];
let restoreFetch: () => void = () => undefined;
afterEach(() => {
  restoreFetch();
  sent.length = 0;
});

/** Answers every request with `body`, recording what the page sent. */
const serve = (body: Schema.Json, status = 200) => {
  const spy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (...[input, init]: Parameters<typeof fetch>) => {
        sent.push(new Request(input, init));
        return Promise.resolve(Response.json(body, { status }));
      },
      { preconnect: () => undefined },
    ),
  );
  restoreFetch = () => spy.mockRestore();
};

/** The editor for a new contact (`null`) or for the loaded sample contact, submitted. */
const submitted = (id: string | null) => {
  const route: Contacts.Route =
    id === null
      ? { _tag: "ContactNew", ws: WS }
      : { _tag: "Contact", ws: WS, id: ContactId.make(id), mode: "edit" };
  const ctx = ctxFor({ route, locale: "en" });
  const initial = Contacts.init(route, ctx).model;
  const message =
    id === null
      ? Contacts.Message.ChangedEditorField({ field: "name", value: "Nordic Craft s.r.o." })
      : Contacts.Message.LoadedDetail({
          seq: 1,
          contact: normalizeContact(CONTACT_VIEW),
          pending: [],
        });
  const ready = Contacts.update(initial, message, ctx).model;
  const save = Contacts.update(ready, Contacts.Message.SubmittedEditor(), ctx);
  return { ctx, model: save.model, command: save.commands?.[0] };
};

describe("Contacts over LocalStore", () => {
  test("update: Confirmed sends If-Match from the loaded revision and opens the saved contact", async () => {
    serve(CONTACT_VIEW);
    const { ctx, model, command } = submitted(CONTACT_ID);
    const reply = await run(command);
    expect(reply._tag).toBe("SavedContact");
    expect(sent[0]?.method).toBe("PUT");
    expect(sent[0]?.headers.get("if-match")).toBe('"3"');
    const saved = Contacts.update(model, reply, ctx);
    expect(saved.model.editor).toBeNull();
    expect(saved.outMessage).toEqual({
      _tag: "Navigate",
      path: `/w/${WS}/contacts/${CONTACT_ID}`,
      replace: false,
    });
  });

  test("create: Confirmed sends a store-minted idempotency key", async () => {
    serve(CONTACT_VIEW, 201);
    const { command } = submitted(null);
    const reply = await run(command);
    expect(reply._tag).toBe("SavedContact");
    expect(sent[0]?.method).toBe("POST");
    expect(sent[0]?.headers.get("idempotency-key")).toBeTruthy();
  });

  test("Queued closes the editor and marks the contact pending without merging the payload", async () => {
    const intent = intentOf(CONTACT_ID);
    const { ctx, model, command } = submitted(CONTACT_ID);
    const reply = await run(command, {
      write: () => Effect.succeed({ _tag: "Queued", intent }),
    });
    expect(reply).toEqual(
      Contacts.Message.QueuedContact({
        edit: {
          intentId: intent.id,
          kind: "contacts.update",
          targetId: CONTACT_ID,
          recordId: CONTACT_ID,
          attention: false,
        },
      }),
    );
    const queued = Contacts.update(model, reply, ctx);
    expect(queued.model.editor).toBeNull();
    expect(queued.model.detail).toEqual(model.detail);
    expect(queued.model.pending).toHaveLength(1);
    expect(queued.outMessage).toEqual({
      _tag: "Navigate",
      path: `/w/${WS}/contacts/${CONTACT_ID}`,
      replace: false,
    });
  });

  test("a queued create returns to the list", async () => {
    const { ctx, model, command } = submitted(null);
    const reply = await run(command, {
      write: () => Effect.succeed({ _tag: "Queued", intent: intentOf(null) }),
    });
    const queued = Contacts.update(model, reply, ctx);
    expect(queued.model.editor).toBeNull();
    expect(queued.outMessage).toEqual({
      _tag: "Navigate",
      path: `/w/${WS}/contacts`,
      replace: false,
    });
  });

  test("Rejected keeps the editor input and shows the error", async () => {
    const { ctx, model, command } = submitted(CONTACT_ID);
    expect(model.editor?.saving).toBe(true);
    const reply = await run(command, {
      write: () =>
        Effect.succeed({ _tag: "Rejected", intent: null, error: Api.UiError.unexpected(500) }),
    });
    expect(reply._tag).toBe("FailedSave");
    const failed = Contacts.update(model, reply, ctx);
    expect(failed.model.editor?.name).toBe(model.editor?.name);
    expect(failed.model.editor?.saving).toBe(false);
    expect(failed.model.editor?.error).toBeTruthy();
  });

  test("pending edits from list render the badge on their row and a pending-creates line", async () => {
    const route: Contacts.Route = { _tag: "Contacts", ws: WS, query: {} };
    const ctx = ctxFor({ route, locale: "en" });
    const initial = Contacts.init(route, ctx);
    const reply = await run(initial.commands?.[0], { list: listWithPending });
    const loaded = Contacts.update(initial.model, reply, ctx).model;
    expect(listed).toEqual(["contacts"]);
    expect(loaded.pending).toHaveLength(2);
    const page = definePage("PendingContactsFixture", {
      ...Contacts,
      init: () => ({ model: loaded }),
    });
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(page, ctx).pipe(Effect.provide(testRunApi())),
    );
    expect(html).toContain(CONTACT_VIEW.name);
    expect(html).toContain("data-pending");
    expect(html).toContain("Needs attention");
    expect(html).toContain("New contacts waiting to sync: 1");
  });

  test("create: Rejected keeps the input and a resubmit reuses the editor's request key", async () => {
    const keys: Array<string> = [];
    const write: LocalStoreService["write"] = (_kind, input) => {
      if (Predicate.hasProperty(input, "requestKey") && Predicate.isString(input.requestKey)) {
        keys.push(input.requestKey);
      }
      return Effect.succeed({ _tag: "Rejected", intent: null, error: Api.UiError.unexpected(422) });
    };
    const { ctx, model, command } = submitted(null);
    const failed = Contacts.update(model, await run(command, { write }), ctx);
    expect(failed.model.editor?.name).toBe("Nordic Craft s.r.o.");
    expect(failed.model.editor?.error).toBeTruthy();
    const again = Contacts.update(failed.model, Contacts.Message.SubmittedEditor(), ctx);
    await run(again.commands?.[0], { write });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1] ?? "");
  });

  test("a 412 on save retains the intent and shows the stale notice", async () => {
    const intent = intentOf(CONTACT_ID);
    const discarded: Array<string> = [];
    const { ctx, model, command } = submitted(CONTACT_ID);
    const reply = await run(command, {
      write: () =>
        Effect.succeed({
          _tag: "Stale",
          intent,
          error: PreconditionFailed.make({ currentRevision: 4 }),
        }),
      discard: (_scope, id) =>
        Effect.sync(() => {
          discarded.push(id);
        }),
    });
    expect(discarded).toEqual([]);
    const failed = Contacts.update(model, reply, ctx);
    expect(failed.model.editor?.error).toBe(
      "This contact changed elsewhere. Reload to get the latest version.",
    );
  });

  test("a stale list reply does not replace the pending edits", () => {
    const route: Contacts.Route = { _tag: "Contacts", ws: WS, query: {} };
    const ctx = ctxFor({ route, locale: "en" });
    const initial = Contacts.init(route, ctx).model;
    const filtered = Contacts.update(
      initial,
      Contacts.Message.SelectedRoleFilter({ role: "customer" }),
      ctx,
    ).model;
    const stale = Contacts.update(
      filtered,
      Contacts.Message.LoadedList({
        seq: 1,
        contacts: [normalizeContact(CONTACT_VIEW)],
        pending: [pendingEdit(intentOf(CONTACT_ID))],
      }),
      ctx,
    ).model;
    expect(stale.pending).toEqual([]);
    expect(stale.list).toEqual(filtered.list);
  });

  test("a contact with pending edits shows the badge and offers no edit or ARES refresh", async () => {
    const ctx = ctxFor({ route: detailRoute, locale: "en" });
    const initial = Contacts.init(detailRoute, ctx).model;
    const contact = { ...normalizeContact(CONTACT_VIEW), ico: "04829132" };
    const loaded = Contacts.update(
      initial,
      Contacts.Message.LoadedDetail({
        seq: 1,
        contact,
        pending: [pendingEdit(intentOf(CONTACT_ID))],
      }),
      ctx,
    ).model;
    const { html } = await render(loaded, ctx);
    expect(html).toContain("data-pending");
    expect(html).toContain("Waiting to sync");
    expect(html).not.toContain("mode=edit");
    expect(
      Contacts.update(loaded, Contacts.Message.ClickedRefreshAres(), ctx).commands,
    ).toBeUndefined();
  });

  test("saving a contact that already has queued edits is refused", () => {
    const route: Contacts.Route = { ...detailRoute, mode: "edit" };
    const ctx = ctxFor({ route, locale: "en" });
    const initial = Contacts.init(route, ctx).model;
    const loaded = Contacts.update(
      initial,
      Contacts.Message.LoadedDetail({
        seq: 1,
        contact: normalizeContact(CONTACT_VIEW),
        pending: [pendingEdit(intentOf(CONTACT_ID))],
      }),
      ctx,
    ).model;
    const save = Contacts.update(loaded, Contacts.Message.SubmittedEditor(), ctx);
    expect(save.commands).toBeUndefined();
    expect(save.model.editor?.saving).toBe(false);
    expect(save.model.editor?.error).toBe(
      "This contact has changes waiting to sync. Edit it after they are sent.",
    );
  });

  test("related documents show the badge on a draft with queued edits", async () => {
    const ctx = ctxFor({ route: detailRoute, locale: "en" });
    const initial = Contacts.init(detailRoute, ctx);
    const reply = await run(initial.commands?.[1], {
      list: relatedDocsWithPending,
    });
    let model = Contacts.update(initial.model, reply, ctx).model;
    expect(model.relatedDocsPending).toHaveLength(1);
    model = Contacts.update(
      model,
      Contacts.Message.LoadedDetail({
        seq: 1,
        contact: normalizeContact(CONTACT_VIEW),
        pending: [],
      }),
      ctx,
    ).model;
    const { html } = await render(model, ctx);
    expect(html).toContain("data-pending");
  });
});

const listed: Array<CachedCollection> = [];

/** A cache answer carrying a stale edit of the sample contact and one queued create. */
function listWithPending<C extends CachedCollection>(
  request: ListRequest<C>,
): Effect.Effect<Listed<C>, Api.UiError>;
function listWithPending(request: {
  readonly collection: CachedCollection;
}): Effect.Effect<unknown, Api.UiError> {
  listed.push(request.collection);
  return Effect.succeed({
    value: { items: [CONTACT_VIEW], nextCursor: null },
    source: "cache",
    pending: [intentOf(CONTACT_ID, true), intentOf(null)],
  });
}

/** The contact's documents: one draft with a queued edit. */
function relatedDocsWithPending<C extends CachedCollection>(
  request: ListRequest<C>,
): Effect.Effect<Listed<C>, Api.UiError>;
function relatedDocsWithPending(request: {
  readonly collection: CachedCollection;
}): Effect.Effect<unknown, Api.UiError> {
  listed.push(request.collection);
  return Effect.succeed({
    value: {
      items: [{ id: DOC_ID, number: null, kind: "invoice", status: "draft" }],
      nextCursor: null,
    },
    source: "server",
    pending: [draftEdit],
  });
}

const reviewIntent: Intent = {
  ...intentOf(CONTACT_ID, true),
  scope: { _tag: "Workspace", workspaceId: DEMO_WORKSPACE.id, userId: DEMO_USER.id },
  base: CONTACT_VIEW,
  payload: { phone: "123", billingEmails: ["mine@example.org"] },
};
const reviewStore: Partial<LocalStoreService> = {
  changes: Stream.empty,
  outbox: () => Effect.succeed([reviewIntent]),
  get: () =>
    Effect.succeed({
      source: "server" as const,
      value: { ...CONTACT_VIEW, revision: 4, billingEmails: ["latest@example.org"] },
      pending: [reviewIntent],
    }),
};
const reopenedReview = async () => {
  serve([DEMO_WORKSPACE]);
  const { ctx, model } = submitted(CONTACT_ID);
  const [watch] = Contacts.subscriptions(ctx, model);
  if (watch?.name !== "edit-review") throw new Error("Missing review watcher");
  const [message] = await Effect.runPromise(
    watch.stream.pipe(Stream.runCollect, Effect.provide(testLocalStore(reviewStore))),
  );
  if (
    message?._tag !== "ReviewEdit" ||
    message.action._tag !== "Read" ||
    message.action.review === null
  )
    throw new Error("Missing stale edit");
  const apply = (current: Contacts.Model, action: ReviewAction) =>
    Contacts.update(current, Contacts.Message.ReviewEdit({ action }), ctx);
  const opened = Contacts.update(model, message, ctx).model;
  return { ctx, apply, opened, read: message.action.review };
};

test("a reopened stale contact keeps typing, selects recipients as a list and rechecks the head on submit", async () => {
  const { ctx, apply, opened } = await reopenedReview();
  const { html } = await render(opened, ctx);
  expect(html).toContain("mine@example.org");
  expect(html).toContain("latest@example.org");
  expect(html).toContain('href="#contact-email-0"');
  expect(apply(opened, { _tag: "Stage" }).model.conflict?.staged).toBeNull();
  const typed = Contacts.update(
    opened,
    Contacts.Message.ChangedEditorField({ field: "note", value: "Still typing" }),
    ctx,
  );
  expect(typed.commands).toBeUndefined();
  const selected = apply(typed.model, { _tag: "Choose", key: "billingEmails", latest: true });
  const staged = apply(selected.model, { _tag: "Stage" });
  expect(staged.model.editor).toMatchObject({
    phone: "123",
    billingEmails: ["latest@example.org"],
    note: "Still typing",
  });
  const saving = apply(staged.model, { _tag: "Submit" });
  const resolved: unknown[] = [];
  const settled = await run(saving.commands?.[0], {
    ...reviewStore,
    resolve: (_scope, _intent, revision, edit) =>
      Effect.sync(() => {
        resolved.push({ revision, payload: edit?.payload });
      }),
  });
  expect(resolved).toEqual([{ revision: 4, payload: { phone: "123", note: "Still typing" } }]);
  expect(Contacts.update(saving.model, settled, ctx).outMessage?._tag).toBe("Navigate");
});

test("review later keeps the intent, stale replies from another account are ignored and a second tab can clear it", async () => {
  const { ctx, apply, opened, read } = await reopenedReview();
  const later = apply(opened, { _tag: "Toggle" });
  expect(later.commands).toBeUndefined();
  expect((await render(later.model, ctx)).html).not.toContain("mine@example.org");
  const cleared = apply(later.model, { _tag: "Read", review: null, failure: null });
  expect(cleared.model.conflict).toBeUndefined();
  expect(
    apply(cleared.model, { _tag: "Read", review: { ...read, userId: "different" }, failure: null })
      .model.conflict,
  ).toBeUndefined();
  const signedOut = { ...ctx, session: { _tag: "Anonymous" as const } };
  expect((await render(opened, signedOut)).html).not.toContain("mine@example.org");
  expect(Arr.some(Contacts.subscriptions(signedOut, opened), (w) => w.name === "edit-review")).toBe(
    false,
  );
});

test("the outbox watcher ignores cache writes and refreshes after a second tab resolves the head", async () => {
  serve([DEMO_WORKSPACE]);
  const { ctx, model } = submitted(CONTACT_ID);
  const [watch] = Contacts.subscriptions(ctx, model);
  if (watch === undefined) throw new Error("Missing watcher");
  const scope = reviewIntent.scope;
  let reads = 0;
  const messages = await Effect.runPromise(
    watch.stream.pipe(
      Stream.runCollect,
      Effect.provide(
        testLocalStore({
          ...reviewStore,
          changes: Stream.make(
            { _tag: "Cache" as const, scope, collections: ["contacts" as const] },
            { _tag: "Outbox" as const, scope },
          ),
          outbox: () => Effect.sync(() => (++reads === 1 ? [reviewIntent] : [])),
        }),
      ),
    ),
  );
  expect(reads).toBe(2);
  const [first, second] = messages;
  if (first === undefined || second === undefined) throw new Error("Missing update");
  const opened = Contacts.update(model, first, ctx);
  expect(opened.model.conflict?.review?.intentId).toBe(reviewIntent.id);
  expect(Contacts.update(opened.model, second, ctx).model.conflict).toBeUndefined();
});

test("loss of write access during review hides both comparison and staged fields", async () => {
  const { ctx, apply, opened } = await reopenedReview();
  const chosen = apply(opened, { _tag: "Choose", key: "billingEmails", latest: false });
  const staged = apply(chosen.model, { _tag: "Stage" });
  const saving = apply(staged.model, { _tag: "Submit" });
  restoreFetch();
  serve([{ ...DEMO_WORKSPACE, role: "accountant" }]);
  const settled = await run(saving.commands?.[0], reviewStore);
  const denied = Contacts.update(saving.model, settled, ctx);
  expect(denied.model.conflict?.failure?.tag).toBe("Forbidden");
  expect((await render(denied.model, ctx)).html).not.toContain("mine@example.org");
});

test("deletion during review preserves typed values and lets the user discard just the reviewed row", async () => {
  const { ctx, apply, opened, read } = await reopenedReview();
  const typed = Contacts.update(
    opened,
    Contacts.Message.ChangedEditorField({ field: "note", value: "Keep locally" }),
    ctx,
  );
  const selected = apply(typed.model, { _tag: "Choose", key: "billingEmails", latest: false });
  const staged = apply(selected.model, { _tag: "Stage" });
  const saving = apply(staged.model, { _tag: "Submit" });
  const settled = await run(saving.commands?.[0], {
    ...reviewStore,
    get: () => Effect.fail(NotFound.make({ entity: "Contact", id: CONTACT_ID })),
  });
  const removed = Contacts.update(saving.model, settled, ctx);
  const { html } = await render(removed.model, ctx);
  expect(html).toContain("This item does not exist or was removed.");
  expect(html).toContain("Keep locally");
  expect(html).toContain("Discard");
  expect(apply(removed.model, { _tag: "Submit" }).commands).toBeUndefined();
  const discarded: string[] = [];
  await run(apply(removed.model, { _tag: "Discard" }).commands?.[0], {
    discard: (_scope, id, key) =>
      Effect.sync(() => {
        discarded.push(id, key ?? "");
      }),
  });
  expect(discarded).toEqual([read.intentId, read.requestKey]);
});

test("an archived contact offers discard instead of waiting for a write that cannot drain", async () => {
  const { ctx, opened } = await reopenedReview();
  const [watch] = Contacts.subscriptions(ctx, opened);
  if (watch === undefined) throw new Error("Missing review watcher");
  const [message] = await Effect.runPromise(
    watch.stream.pipe(
      Stream.runCollect,
      Effect.provide(
        testLocalStore({
          ...reviewStore,
          get: () =>
            Effect.succeed({
              source: "server" as const,
              value: { ...CONTACT_VIEW, archived: true },
              pending: [reviewIntent],
            }),
        }),
      ),
    ),
  );
  if (message === undefined) throw new Error("Missing archive notification");
  const next = Contacts.update(opened, message, ctx);
  const { html } = await render(next.model, ctx);
  expect(html).toContain("This contact has been archived.");
  expect(html).toContain("Discard");
});
