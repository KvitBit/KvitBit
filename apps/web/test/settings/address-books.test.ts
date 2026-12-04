import { expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import type { AddressBookView } from "@kvitbit/api-contract";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Remote from "../../src/app/remote";
import { init, Message, type Route, update, view } from "../../src/page/settings/settings";
import { mockWire, run } from "../public/wire";
import { ctxFor, DEMO_WORKSPACE, WS } from "../support";

const route: Route = { _tag: "Settings", ws: WS, section: "addressBooks" };
const context = (role: "owner" | "member", closed = false) => ({
  ...ctxFor({ route, locale: "cs" }),
  workspace: { ...DEMO_WORKSPACE, role, closed },
});
const book: AddressBookView = {
  id: "book-1",
  name: "Directory",
  kind: "carddav",
  url: "https://example.com/contacts",
  hasCredentials: false,
  health: "healthy",
  unstableSince: null,
  lastProbeAt: null,
  revision: 1,
};

test("a member or closed workspace sees the backend without management requests", async () => {
  const wire = mockWire((request) => {
    expect(new URL(request.url).pathname).toEndWith("/contacts-backend");
    return Response.json({ backend: "byo", addressBookId: book.id });
  });
  try {
    await Promise.all(
      Arr.map([context("member"), context("owner", true)], async (ctx) => {
        const loaded = init(route, ctx);
        expect(loaded.commands).toHaveLength(1);
        expect(loaded.model.addressBooks._tag).toBe("Idle");
        const reply = await run(loaded.commands?.[0]);
        const model = update(loaded.model, reply, ctx).model;
        expect(Remote.dataOf(model.contactsBackend)).toEqual({
          backend: "byo",
          addressBookId: book.id,
        });
        expect(update(model, Message.OpenAddressBook({ bookId: book.id }), ctx).model).toBe(model);
        expect(update(model, Message.SaveAddressBook(), ctx).commands).toBeUndefined();
        const fixture = Html.component({
          name: "ReadOnlyAddressBookFixture",
          model: Schema.Null,
          message: Message,
        }).make({
          init: () => null,
          update: () => null,
          view: (h) => renderActions(h, view(model, ctx, createSend(Symbol("test")))),
        });
        const { html } = await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
        expect(html).toContain(`připojený adresář (${book.id})`);
      }),
    );
  } finally {
    wire.mockRestore();
  }
});

test("Settings creates an address book, loads its current revision, updates and removes it", async () => {
  const ctx = context("owner");
  const updated = { ...book, name: "Team Directory", revision: 3 };
  const writes: unknown[] = [];
  let current = { ...book, revision: 2 };
  const wire = mockWire(async (request) => {
    const path = new URL(request.url).pathname;
    if (Str.endsWith(path, "/contacts-backend")) return Response.json({ backend: "builtin" });
    if (request.method === "GET") {
      return Response.json(Str.endsWith(path, `/${book.id}`) ? current : []);
    }
    writes.push({
      method: request.method,
      revision: request.headers.get("if-match"),
      hasKey: request.headers.has("idempotency-key"),
      body: request.method === "DELETE" ? null : await request.json(),
    });
    if (request.method === "POST") return Response.json(book, { status: 201 });
    if (request.method === "PUT") {
      current = updated;
      return Response.json(updated);
    }
    return new Response(null, { status: 204 });
  });
  try {
    const loaded = init(route, ctx);
    let model = loaded.model;
    for (const reply of await Promise.all(Arr.map(loaded.commands ?? [], run))) {
      model = update(model, reply, ctx).model;
    }
    expect(Remote.dataOf(model.addressBooks)).toEqual([]);
    const dispatch = (message: Message) => {
      const result = update(model, message, ctx);
      model = result.model;
      return result.commands?.[0];
    };
    dispatch(Message.OpenAddressBook({ bookId: null }));
    dispatch(Message.ChangeAddressBookField({ field: "name", value: book.name }));
    dispatch(Message.ChangeAddressBookField({ field: "url", value: book.url }));
    dispatch(await run(dispatch(Message.SaveAddressBook())));
    expect(Remote.dataOf(model.addressBooks)).toEqual([book]);
    dispatch(await run(dispatch(Message.OpenAddressBook({ bookId: book.id }))));
    dispatch(Message.ChangeAddressBookField({ field: "name", value: updated.name }));
    dispatch(await run(dispatch(Message.SaveAddressBook())));
    expect(Remote.dataOf(model.addressBooks)).toEqual([updated]);

    dispatch(await run(dispatch(Message.OpenAddressBook({ bookId: book.id }))));
    dispatch(Message.ConfirmRemoveAddressBook({ confirming: true }));
    dispatch(await run(dispatch(Message.RemoveAddressBook())));
    expect(Remote.dataOf(model.addressBooks)).toEqual([]);
    expect(writes).toEqual([
      {
        method: "POST",
        revision: null,
        hasKey: true,
        body: { name: book.name, kind: book.kind, url: book.url },
      },
      {
        method: "PUT",
        revision: '"2"',
        hasKey: false,
        body: { name: updated.name, kind: book.kind, url: book.url },
      },
      { method: "DELETE", revision: '"3"', hasKey: false, body: null },
    ]);
  } finally {
    wire.mockRestore();
  }
});

test("a detail reply from a closed editor cannot populate a newly opened draft", () => {
  const ctx = context("owner");
  const started = init(route, ctx);
  const opened = update(started.model, Message.OpenAddressBook({ bookId: book.id }), ctx);
  const seq = Remote.seqOf(opened.model.addressBookEditor.detail);
  const closed = update(opened.model, Message.CloseAddressBook(), ctx);
  const draft = update(closed.model, Message.OpenAddressBook({ bookId: null }), ctx);
  const reply = update(draft.model, Message.GotAddressBook({ seq, book }), ctx);
  expect(reply.model.addressBookEditor.draft.name).toBe("");
});

test("an address book failure is localized and the Settings screen can retry", async () => {
  const ctx = context("owner");
  const started = init(route, ctx);
  const wire = mockWire(() =>
    Response.json(
      {
        _tag: "Unavailable",
        dependency: "address_book",
      },
      { status: 503 },
    ),
  );
  try {
    const reply = await run(started.commands?.[0]);
    expect(reply._tag).toBe("FailedAddressBooks");
    const model = update(started.model, reply, ctx).model;
    const fixture = Html.component({
      name: "AddressBooksFixture",
      model: Schema.Null,
      message: Message,
    }).make({
      init: () => null,
      update: () => null,
      view: (h) => renderActions(h, view(model, ctx, createSend(Symbol("test")))),
    });
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
    expect(html).toContain("Adresář se nepodařilo načíst.");
    const retry = update(model, Message.RetryAddressBooks(), ctx);
    expect(Remote.seqOf(retry.model.addressBooks)).toBe(Remote.seqOf(model.addressBooks) + 1);
    expect(retry.commands).toHaveLength(2);
  } finally {
    wire.mockRestore();
  }
});
