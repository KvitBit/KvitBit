import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { HtmlServer } from "@effect/ui/html";
import { ContactId } from "@kvitbit/domain";
import { Api } from "@kvitbit/ui-port";
import type {
  CachedCollection,
  Intent,
  Listed,
  ListRequest,
  LocalStoreShape,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type { PageCommand } from "../../src/app/commands";
import { definePage } from "../../src/app/page";
import * as Contacts from "../../src/page/records/contacts.etsx";
import { normalizeContact } from "../../src/page/records/shared.etsx";
import { ctxFor, WS } from "../support";
import { testRunApi } from "../support/local-store";

const CONTACT_ID = "0193a000-0000-7000-8000-000000000201";
const CONTACT_VIEW = {
  id: CONTACT_ID,
  roles: ["customer"],
  name: "Nordic Craft s.r.o.",
  ico: null,
  dic: null,
  address: { street: null, city: null, postalCode: null, country: "CZ" },
  billingEmails: [],
  defaults: {},
  archived: false,
  revision: 3,
};

const intentOf = (targetId: string | null, stale = false): Intent => ({
  id: `intent-${targetId ?? "new"}`,
  kind: targetId === null ? "contacts.create" : "contacts.update",
  scope: { _tag: "Workspace", userId: "user", workspaceId: "ws" },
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

const run = <M>(command: PageCommand<M> | undefined, store: Partial<LocalStoreShape> = {}) => {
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
      ? { _tag: "Contact", ws: WS, id: "new", mode: "edit" }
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
