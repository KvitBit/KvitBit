import { expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import type { AddressBookView } from "@kvitbit/api-contract";
import { AddressBookId } from "@kvitbit/domain/contract";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failureFromUnknown } from "../../src/app/api";
import * as Remote from "../../src/app/remote";
import { init, Message, type Route, update, view } from "../../src/page/settings/settings";
import { mockWire, run } from "../public/wire";
import { ctxFor, DEMO_WORKSPACE, WS } from "../support";

const route: Route = { _tag: "Settings", ws: WS, section: "addressBooks" };
const context = (role: "owner" | "admin" | "member", closed = false) => ({
  ...ctxFor({ route, locale: "cs" }),
  workspace: { ...DEMO_WORKSPACE, role, closed },
});
const book: AddressBookView = {
  id: AddressBookId.make("0192f0c4-0000-7000-8000-000000000001"),
  name: "Directory",
  kind: "carddav",
  url: "https://example.com/contacts",
  hasCredentials: false,
  health: "healthy",
  unstableSince: null,
  lastProbeAt: null,
  revision: 1,
};

const renderSettings = (
  model: ReturnType<typeof init>["model"],
  ctx: ReturnType<typeof context>,
) => {
  const fixture = Html.component({
    name: "AddressBooksFixture",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, view(model, ctx, createSend(Symbol("test")))),
  });
  return Effect.runPromise(HtmlServer.renderToHtml(fixture, {}));
};

test("retains the open address-book draft across Settings tabs", () => {
  const ctx = context("owner");
  const started = init(route, ctx).model;
  const opened = update(started, Message.OpenAddressBook({ bookId: null }), ctx).model;
  const user = update(
    opened,
    Message.ChangeAddressBookField({ field: "username", value: "demo-user" }),
    ctx,
  ).model;
  const draft = update(
    user,
    Message.ChangeAddressBookField({ field: "password", value: "demo-password" }),
    ctx,
  ).model;
  const numbering = ctxFor({ route: { _tag: "Settings", ws: WS, section: "numbering" } });
  const other = update(draft, Message.OpenedSection({ section: "numbering" }), numbering);
  const reopened = update(other.model, Message.OpenedSection({ section: "addressBooks" }), ctx);
  expect(reopened.model.addressBookEditor.open).toBe(true);
  expect(reopened.model.addressBookEditor.draft).toEqual(draft.addressBookEditor.draft);
});

test("members see the source and closed workspace owners can read their books", async () => {
  const wire = mockWire((request) => {
    expect(request.method).toBe("GET");
    if (Str.endsWith(new URL(request.url).pathname, "/address-books")) return Response.json([book]);
    return Response.json({ backend: "byo", addressBookId: book.id });
  });
  try {
    await Promise.all(
      Arr.map([context("member"), context("owner", true)], async (ctx) => {
        const loaded = init(route, ctx);
        const closed = ctx.workspace.closed;
        expect(loaded.commands).toHaveLength(closed ? 2 : 1);
        const replies = await Promise.all(Arr.map(loaded.commands ?? [], run));
        const model = Arr.reduce(
          replies,
          loaded.model,
          (current, reply) => update(current, reply, ctx).model,
        );
        expect(Remote.dataOf(model.contactsBackend)).toEqual({
          backend: "byo",
          addressBookId: book.id,
        });
        expect(update(model, Message.OpenAddressBook({ bookId: book.id }), ctx).model).toBe(model);
        expect(update(model, Message.SaveAddressBook(), ctx).commands).toBeUndefined();
        const { html } = await renderSettings(model, ctx);
        expect(html).toContain(`připojený adresář (${book.id})`);
        expect(Str.includes(html, book.name)).toBe(closed);
        expect(html).not.toContain(`Upravit ${book.name}`);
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
  let current = { ...book, revision: 2, hasCredentials: true };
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
    dispatch(Message.RetryAddressBooks());
    const staleSeq = Remote.seqOf(model.addressBooks);
    dispatch(await run(dispatch(Message.OpenAddressBook({ bookId: book.id }))));
    const { html } = await renderSettings(model, ctx);
    expect(html).toContain("zadejte přihlašovací údaje znovu");
    expect(html).toContain("data-feedback-private");
    dispatch(Message.ChangeAddressBookField({ field: "name", value: updated.name }));
    dispatch(await run(dispatch(Message.SaveAddressBook())));
    dispatch(Message.GotAddressBooks({ seq: staleSeq, data: [book] }));
    expect(Remote.dataOf(model.addressBooks)).toEqual([updated]);

    dispatch(await run(dispatch(Message.OpenAddressBook({ bookId: book.id }))));
    dispatch(Message.ConfirmRemoveAddressBook({ confirming: true }));
    expect((await renderSettings(model, ctx)).html).toContain("Odebrat adresář?");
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

test.each([
  ["address_book.url_refused", "Tuto adresu adresáře nelze použít."],
  ["address_book.in_use", "Tento adresář se používá a nelze ho odebrat."],
] as const)("shows the issue code %s after an address-book mutation fails", async (code, label) => {
  const ctx = context("owner");
  const started = init(route, ctx);
  const opened = update(started.model, Message.OpenAddressBook({ bookId: null }), ctx);
  const failure = failureFromUnknown({
    _tag: "Invalid",
    issues: [{ path: [], code }],
  });
  const failed = update(
    opened.model,
    Message.FailedAddressBookMutation({ failure, createKey: null }),
    ctx,
  );
  expect((await renderSettings(failed.model, ctx)).html).toContain(label);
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
    const { html } = await renderSettings(model, ctx);
    expect(html).toContain("Adresář se nepodařilo načíst.");
    const retry = update(model, Message.RetryAddressBooks(), ctx);
    expect(Remote.seqOf(retry.model.addressBooks)).toBe(Remote.seqOf(model.addressBooks) + 1);
    expect(retry.commands).toHaveLength(2);
  } finally {
    wire.mockRestore();
  }
});

test("only the owner switches the contact source; a failure keeps the current source", async () => {
  const writes: unknown[] = [];
  let refuse = false;
  const wire = mockWire(async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method === "PUT") {
      writes.push(await request.json());
      return refuse
        ? Response.json({ _tag: "Unavailable", reason: "store" }, { status: 503 })
        : Response.json({ backend: "byo", addressBookId: book.id });
    }
    if (Str.endsWith(path, "/address-books")) return Response.json([book]);
    return Response.json({ backend: "builtin" });
  });
  const load = async (ctx: ReturnType<typeof context>) => {
    const loaded = init(route, ctx);
    let model = loaded.model;
    for (const reply of await Promise.all(Arr.map(loaded.commands ?? [], run))) {
      model = update(model, reply, ctx).model;
    }
    return model;
  };
  const target = Message.SwitchContactsBackend({
    setting: { backend: "byo", addressBookId: book.id },
  });
  try {
    const adminCtx = context("admin");
    const adminModel = await load(adminCtx);
    expect(update(adminModel, target, adminCtx).commands).toBeUndefined();
    expect((await renderSettings(adminModel, adminCtx)).html).not.toContain("kb-contacts-backend");

    const ctx = context("owner");
    let model = await load(ctx);
    expect((await renderSettings(model, ctx)).html).toContain("kb-contacts-backend");
    const switched = update(model, target, ctx);
    model = update(switched.model, await run(switched.commands?.[0]), ctx).model;
    expect(Remote.dataOf(model.contactsBackend)).toEqual({
      backend: "byo",
      addressBookId: book.id,
    });

    refuse = true;
    const back = update(
      model,
      Message.SwitchContactsBackend({ setting: { backend: "builtin" } }),
      ctx,
    );
    model = update(back.model, await run(back.commands?.[0]), ctx).model;
    expect(model.backendSwitch.failure).not.toBeNull();
    expect(model.backendSwitch.busy).toBe(false);
    expect(Remote.dataOf(model.contactsBackend)).toEqual({
      backend: "byo",
      addressBookId: book.id,
    });
    expect(writes).toEqual([{ backend: "byo", addressBookId: book.id }, { backend: "builtin" }]);
  } finally {
    wire.mockRestore();
  }
});

test("existing address book edit uses Autosave without locking inputs and surfaces ValidationError", async () => {
  const ctx = context("owner");
  const targetBook: AddressBookView = {
    ...book,
    id: AddressBookId.make("0192f0c4-0000-7000-8000-000000000002"),
    revision: 1,
  };
  const loaded = update(
    update(init(route, ctx).model, Message.GotAddressBooks({ seq: 1, data: [targetBook] }), ctx)
      .model,
    Message.GotContactsBackend({ seq: 1, data: { backend: "builtin" } }),
    ctx,
  ).model;

  const opened = update(loaded, Message.OpenAddressBook({ bookId: targetBook.id }), ctx).model;
  const ready = update(
    opened,
    Message.GotAddressBook({
      seq: Remote.seqOf(opened.addressBookEditor.detail),
      book: targetBook,
    }),
    ctx,
  ).model;

  // Invalid draft surfaces ValidationError via AutosaveStatus
  const cleared = update(
    ready,
    Message.ChangeAddressBookField({ field: "name", value: "   " }),
    ctx,
  ).model;
  const invalidFlush = update(cleared, Message.SaveAddressBook(), ctx);
  expect(invalidFlush.model.addressBookEditor.autosave.status._tag).toBe("ValidationError");
  expect(invalidFlush.commands ?? []).toEqual([]);
  expect((await renderSettings(invalidFlush.model, ctx)).html).toContain(
    'data-testid="autosave-status"',
  );

  // Valid edit + flush starts write without setting busy=true, allowing trailing edits, Remove, and Close
  const edited = update(
    ready,
    Message.ChangeAddressBookField({ field: "name", value: "Renamed" }),
    ctx,
  ).model;
  const saving = update(edited, Message.SaveAddressBook(), ctx);
  expect(saving.model.addressBookEditor.autosave.status._tag).toBe("Saving");
  expect(saving.model.addressBookEditor.busy).toBe(false);
  expect(saving.commands).toHaveLength(1);

  // Trailing edit while in-flight is accepted
  const trailing = update(
    saving.model,
    Message.ChangeAddressBookField({ field: "name", value: "Renamed twice" }),
    ctx,
  ).model;
  expect(trailing.addressBookEditor.draft.name).toBe("Renamed twice");

  // ConfirmRemove and Close are not blocked while autosave is in-flight
  const confirming = update(
    saving.model,
    Message.ConfirmRemoveAddressBook({ confirming: true }),
    ctx,
  ).model;
  expect(confirming.addressBookEditor.confirming).toBe(true);

  const closed = update(saving.model, Message.CloseAddressBook(), ctx).model;
  expect(closed.addressBookEditor.open).toBe(false);

  // Stale SavedAddressBook after close updates list in place without duplicating rows
  const afterCloseReply = update(
    closed,
    Message.SavedAddressBook({
      book: { ...targetBook, name: "Renamed", revision: 2 },
      seq: 1,
    }),
    ctx,
  ).model;
  expect(Remote.dataOf(afterCloseReply.addressBooks)).toHaveLength(1);
  expect(Remote.dataOf(afterCloseReply.addressBooks)?.[0]?.name).toBe("Renamed");
});
