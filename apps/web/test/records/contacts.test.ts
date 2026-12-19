import { describe, expect, test } from "bun:test";
import { HtmlServer } from "@effect/ui/html";
import { HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { ContactId } from "@kvitbit/domain";
import { I18n } from "@kvitbit/ui-port";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { failureFromUnknown } from "../../src/app/api";
import { definePage } from "../../src/app/page";
import * as Contacts from "../../src/page/records/contacts";
import { type ContactRecord, normalizeContact } from "../../src/page/records/shared";
import { mockWire, run } from "../public/wire";
import { ctxFor, renderPath, WS } from "../support";
import { testRunApi } from "../support/local-store";

const HEADER_RE = /<header\b[^>]*>[\s\S]*?<\/header>/;
const HEADER_ACTIONS_ORDER_RE = /Browse address books[\s\S]*New contact/;
const ADVANCED_OVERRIDES_RE =
  /<details\b[^>]*data-testid="contact-advanced-overrides"[^>]*>[\s\S]*?<\/details>/;
const DETAILS_OPEN_RE = /<details\b[^>]*>/;

const SAMPLE_CONTACT: ContactRecord = {
  id: "0193a000-0000-7000-8000-000000000201",
  roles: ["customer"],
  name: "Nordic Craft s.r.o.",
  ico: "04829132",
  dic: "CZ04829132",
  legalForm: "s.r.o.",
  address: { street: "Křižíkova 148", city: "Praha 8", postalCode: "186 00", country: "CZ" },
  billingEmails: ["fakturace@nordiccraft.cz"],
  phone: "+420 222 111 333",
  note: null,
  defaults: {
    currency: "EUR",
    language: "en",
    dueDays: 21,
    paymentMethod: "bank_transfer",
    reminderPolicy: { mode: "custom", offsetsDays: [7, 14] },
  },
  registryFetchedAt: "2026-11-10T09:15:00.000Z",
  archived: false,
  revision: 2,
};

describe("Contacts page TEA", () => {
  test("normalizes source metadata on adopted and built-in contacts", () => {
    const contact = {
      id: ContactId.make(SAMPLE_CONTACT.id),
      roles: ["customer" as const] as const,
      name: SAMPLE_CONTACT.name,
      ico: null,
      dic: null,
      legalForm: null,
      address: { street: null, city: null, postalCode: null, country: "CZ" },
      billingEmails: [],
      phone: null,
      note: null,
      archived: false,
      registryFetchedAt: null,
      defaults: {},
      revision: 1,
    };
    expect(normalizeContact(contact).sourceBookId).toBeUndefined();
    expect(
      normalizeContact({
        ...contact,
        remote: {
          bookId: "book-a",
          uid: "uid-1",
          uidSynthetic: false,
          particularsAt: null,
          missingAt: null,
        },
      }),
    ).toMatchObject({
      id: contact.id,
      name: contact.name,
      sourceBookId: "book-a",
    });
  });

  test("init loads contacts list and handles live search & role filters with stale-seq safety", () => {
    const route: Contacts.Route = { _tag: "Contacts", ws: WS, query: {} };
    const ctx = ctxFor({ route, locale: "cs" });
    let { model, commands } = Contacts.init(route, ctx);
    expect(model.list._tag).toBe("Loading");
    expect(commands?.length).toBe(1);
    expect(Contacts.title(model, ctx)).toBe("Kontakty");

    // Role filter bumps seq to 2
    const filtered = Contacts.update(
      model,
      Contacts.Message.SelectedRoleFilter({ role: "customer" }),
      ctx,
    );
    model = filtered.model;
    expect(filtered.commands?.length).toBe(1);

    // Stale seq 1 response dropped
    model = Contacts.update(
      model,
      Contacts.Message.LoadedList({ seq: 1, contacts: [], pending: [] }),
      ctx,
    ).model;
    expect(model.list._tag).toBe("Loading");

    // Current seq 2 response applied
    model = Contacts.update(
      model,
      Contacts.Message.LoadedList({ seq: 2, contacts: [SAMPLE_CONTACT], pending: [] }),
      ctx,
    ).model;
    expect(model.list._tag).toBe("Loaded");
    if (model.list._tag !== "Loaded") throw new Error("Expected Loaded");
    expect(model.list.data).toHaveLength(1);
    expect(model.list.data[0]?.name).toBe("Nordic Craft s.r.o.");
  });

  test("browses successive address-book pages, retries provider failures, and reloads after adoption", async () => {
    const route: Contacts.Route = { _tag: "Contacts", ws: WS, query: {} };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Contacts.init(route, ctx);
    const step = (message: Contacts.Message) => {
      const result = Contacts.update(model, message, ctx);
      model = result.model;
      return result.commands;
    };
    const card = {
      uid: "first",
      fn: "First contact",
      org: null,
      emails: [],
      contactId: null,
    };
    expect(step(Contacts.Message.OpenedAddressBooks())).toHaveLength(1);
    step(Contacts.Message.LoadedAddressBooks({ books: [{ id: "book", name: "Clients" }] }));
    expect(step(Contacts.Message.RequestedCards({ bookId: "book", append: false }))).toHaveLength(
      1,
    );
    step(Contacts.Message.LoadedCards({ cards: [card], cursor: "second-page" }));
    expect(step(Contacts.Message.RequestedCards({ bookId: "book", append: true }))).toHaveLength(1);
    const failure = failureFromUnknown(new Error("provider unavailable"));
    step(Contacts.Message.FailedAddressBook({ failure }));
    expect(model.addressBook.failure).toEqual(failure);
    expect(model.addressBook.cards).toEqual([card]);
    expect(step(Contacts.Message.RequestedCards({ bookId: "book", append: true }))).toHaveLength(1);
    const second = { ...card, uid: "second" };
    step(Contacts.Message.LoadedCards({ cards: [second], cursor: null }));
    expect(model.addressBook.cards).toEqual([card, second]);
    expect(step(Contacts.Message.RequestedCards({ bookId: "book", append: true }))).toBeUndefined();
    const fixture = definePage("PopulatedAddressBookFixture", {
      ...Contacts,
      init: () => ({ model }),
    });
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(fixture, ctx).pipe(Effect.provide(testRunApi())),
    );
    expect(html).toContain("All contacts loaded");

    if (ctx.workspace === null) throw new Error("Missing test workspace");
    const accountant = { ...ctx, workspace: { ...ctx.workspace, role: "accountant" as const } };
    const adopt = Contacts.Message.RequestedAdoption({ uid: card.uid });
    expect(Contacts.update(model, adopt, accountant).commands).toBeUndefined();
    expect(step(adopt)).toHaveLength(1);
    const intent = model.addressBook.adoption;
    step(Contacts.Message.FailedAddressBook({ failure }));
    expect(step(adopt)).toHaveLength(1);
    expect(model.addressBook.adoption).toEqual(intent);
    expect(
      step(Contacts.Message.AdoptedCard({ uid: card.uid, contactId: SAMPLE_CONTACT.id })),
    ).toHaveLength(1);
    expect(model.addressBook.cards[0]?.contactId).toBe(ContactId.make(SAMPLE_CONTACT.id));
    expect(model.list._tag).toBe("Loading");
  });

  test("renders an empty selected address book in Czech", async () => {
    const route: Contacts.Route = { _tag: "Contacts", ws: WS, query: {} };
    const page = definePage("EmptyAddressBookFixture", {
      ...Contacts,
      init(initialRoute, ctx) {
        const { model } = Contacts.init(initialRoute, ctx);
        const opened = Contacts.update(model, Contacts.Message.OpenedAddressBooks(), ctx);
        const books = Contacts.update(
          opened.model,
          Contacts.Message.LoadedAddressBooks({ books: [{ id: "empty", name: "Adresář" }] }),
          ctx,
        );
        const selected = Contacts.update(
          books.model,
          Contacts.Message.RequestedCards({ bookId: "empty", append: false }),
          ctx,
        );
        const empty = Contacts.update(
          selected.model,
          Contacts.Message.LoadedCards({ cards: [], cursor: null }),
          ctx,
        );
        return { model: empty.model };
      },
    });
    const { html } = await Effect.runPromise(
      HtmlServer.renderToHtml(page, ctxFor({ route, locale: "cs" })).pipe(
        Effect.provide(testRunApi()),
      ),
    );
    expect(html).toContain("Adresář neobsahuje žádné kontakty");
    expect(html).not.toContain("Načíst další kontakty");
  });

  test("refresh keeps source details and reloads contacts after a missing-source response", () => {
    const route: Contacts.Route = {
      _tag: "Contact",
      ws: WS,
      id: ContactId.make(SAMPLE_CONTACT.id),
      mode: "view",
    };
    const ctx = ctxFor({ route });
    const contact = { ...SAMPLE_CONTACT, sourceBookId: "book" };
    const { model } = Contacts.init(route, ctx);
    const loaded = Contacts.update(
      model,
      Contacts.Message.LoadedDetail({ seq: 1, contact, pending: [] }),
      ctx,
    );
    const refresh = Contacts.Message.RequestedSourceRefresh();
    if (ctx.workspace === null) throw new Error("Missing test workspace");
    const accountant = { ...ctx, workspace: { ...ctx.workspace, role: "accountant" as const } };
    expect(Contacts.update(loaded.model, refresh, accountant).commands).toBeUndefined();
    const pending = Contacts.update(loaded.model, refresh, ctx);
    expect(pending.commands).toHaveLength(1);
    expect(
      Contacts.update(pending.model, Contacts.Message.ClickedRefreshAres(), ctx).commands,
    ).toBeUndefined();
    const ares = Contacts.update(loaded.model, Contacts.Message.ClickedRefreshAres(), ctx);
    expect(ares.commands).toHaveLength(1);
    expect(Contacts.update(ares.model, refresh, ctx).commands).toBeUndefined();
    const refreshed = Contacts.update(
      pending.model,
      Contacts.Message.RefreshedSource({ contact, outcome: "missing" }),
      ctx,
    );
    expect(refreshed.commands).toHaveLength(1);
    expect(refreshed.model.addressBook.outcome).toBe("missing");
    expect(refreshed.model.detail).toMatchObject({ _tag: "Loaded", data: contact });
    const stale = Contacts.update(
      pending.model,
      Contacts.Message.RefreshedSource({
        contact: { ...contact, revision: 1 },
        outcome: "updated",
      }),
      ctx,
    );
    expect(stale.model.detail).toMatchObject({
      _tag: "Loaded",
      data: { revision: contact.revision },
    });
    const wrongContact = Contacts.update(
      pending.model,
      Contacts.Message.RefreshedSource({
        contact: { ...contact, id: "0193a000-0000-7000-8000-000000000202", revision: 3 },
        outcome: "updated",
      }),
      ctx,
    );
    expect(wrongContact.model.detail).toMatchObject({ _tag: "Loaded", data: contact });
  });

  test("ARES IČO lookup validates checksum and populates contact editor", () => {
    const route: Contacts.Route = { _tag: "ContactNew", ws: WS };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Contacts.init(route, ctx);

    // Invalid IČO rejected client-side
    model = Contacts.update(
      model,
      Contacts.Message.ChangedEditorField({ field: "icoLookup", value: "99999999" }),
      ctx,
    ).model;
    const bad = Contacts.update(model, Contacts.Message.ClickedLookupAres(), ctx);
    expect(bad.commands ?? []).toHaveLength(0);
    expect(bad.model.editor?.aresError).not.toBeNull();

    // Valid IČO (Alza 27082440) dispatches lookup
    model = Contacts.update(
      model,
      Contacts.Message.ChangedEditorField({ field: "icoLookup", value: "27082440" }),
      ctx,
    ).model;
    const ok = Contacts.update(model, Contacts.Message.ClickedLookupAres(), ctx);
    expect(ok.commands?.length).toBe(1);
    const seq = ok.model.editor?.aresSeq ?? 0;
    const filled = Contacts.update(
      ok.model,
      Contacts.Message.LoadedAresLookup({ seq, contact: SAMPLE_CONTACT }),
      ctx,
    );
    expect(filled.model.editor?.name).toBe("Nordic Craft s.r.o.");
    expect(filled.model.editor?.dic).toBe("CZ04829132");
  });

  test("editor override clear resets billing default back to workspace inheritance", () => {
    const route: Contacts.Route = {
      _tag: "Contact",
      ws: WS,
      id: ContactId.make(SAMPLE_CONTACT.id),
      mode: "edit",
    };
    const ctx = ctxFor({ route });
    let { model } = Contacts.init(route, ctx);
    model = Contacts.update(
      model,
      Contacts.Message.LoadedDetail({ seq: 1, contact: SAMPLE_CONTACT, pending: [] }),
      ctx,
    ).model;
    expect(model.editor?.currencyOverride).toBe("EUR");
    model = Contacts.update(
      model,
      Contacts.Message.ClearedOverride({ field: "currencyOverride" }),
      ctx,
    ).model;
    expect(model.editor?.currencyOverride).toBe("");
  });

  test.each(I18n.LOCALES)(
    "saves contact email texts under a %s language override",
    async (language) => {
      const route: Contacts.Route = { _tag: "ContactNew", ws: WS };
      const ctx = ctxFor({ route, locale: language });
      let { model } = Contacts.init(route, ctx);
      for (const [field, value] of [
        ["name", "Nordic Craft"],
        ["languageOverride", language],
        ["emailDocSubject", "Subject"],
        ["emailDocBody", "Body"],
      ] as const) {
        model = Contacts.update(
          model,
          Contacts.Message.ChangedEditorField({ field, value }),
          ctx,
        ).model;
      }
      const saving = Contacts.update(model, Contacts.Message.SubmittedEditor(), ctx);
      const wire = mockWire(async (request) => {
        expect(await request.json()).toMatchObject({
          defaults: { language, emailTexts: { document: { [language]: { subject: "Subject" } } } },
        });
        return Response.json({ ...SAMPLE_CONTACT, revision: 1 });
      });
      try {
        await run(saving.commands?.[0]);
        expect(wire).toHaveBeenCalledTimes(1);
      } finally {
        wire.mockRestore();
      }
    },
  );

  test("SSR renders contacts list and new contact editor in cs and en", async () => {
    const csList = await renderPath(`/w/${WS}/contacts`, { locale: "cs" });
    expect(csList.title).toContain("Kontakty");
    expect(csList.html).toContain('data-slot="rec-toolbar"');

    const enNew = await renderPath(`/w/${WS}/contacts/new?mode=edit`, { locale: "en" });
    expect(enNew.title).toContain("New contact");
    expect(enNew.html).toContain("ARES");
    const advancedOverrides = Option.getOrThrow(Str.match(ADVANCED_OVERRIDES_RE)(enNew.html));
    const details = advancedOverrides[0];
    const detailsOpeningTag = Option.getOrThrow(Str.match(DETAILS_OPEN_RE)(details))[0];
    expect(detailsOpeningTag).not.toContain("open");
    expect(details).toContain('id="contact-def-currency"');
    expect(enNew.html).toContain("Advanced billing and email overrides");
  });

  test("pasting a full address into the contact editor prefills empty address fields", async () => {
    const route: Contacts.Route = { _tag: "ContactNew", ws: WS };
    const ctx = ctxFor({ route, locale: "en" });
    const ContactsPage = definePage("Contacts", Contacts);
    const streetInput = Locator.attr("id", "contact-street");
    const cityInput = Locator.attr("id", "contact-city");
    const postalInput = Locator.attr("id", "contact-postal");
    const countryInput = Locator.attr("id", "contact-country");

    await Effect.gen(function* () {
      const scene = yield* HtmlScene.make(ContactsPage, ctx);
      scene.fire(streetInput, "paste", { text: "Jankovcova 1522/53" }).expectIgnored();
      scene
        .fire(streetInput, "paste", { text: "Štefánikova 12, 811 05 Bratislava, Slovensko" })
        .expectDefaultPrevented()
        .expect(streetInput)
        .toHaveValue("Štefánikova 12")
        .expect(cityInput)
        .toHaveValue("Bratislava")
        .expect(postalInput)
        .toHaveValue("811 05")
        .expect(countryInput)
        .toHaveValue("SK");
    }).pipe(Effect.scoped, Effect.runPromise);
  });

  test("renders a loaded contact in the list and on its detail page", async () => {
    const contact = { ...SAMPLE_CONTACT, legalForm: "112" };
    const listRoute: Contacts.Route = { _tag: "Contacts", ws: WS, query: {} };
    const detailRoute: Contacts.Route = {
      _tag: "Contact",
      ws: WS,
      id: ContactId.make(SAMPLE_CONTACT.id),
      mode: "view",
    };
    const page = definePage("LoadedContactsFixture", {
      ...Contacts,
      init(route, ctx) {
        const { model } = Contacts.init(route, ctx);
        const message =
          route._tag === "Contacts"
            ? Contacts.Message.LoadedList({ seq: 1, contacts: [contact], pending: [] })
            : Contacts.Message.LoadedDetail({ seq: 1, contact, pending: [] });
        return { model: Contacts.update(model, message, ctx).model };
      },
    });
    const list = HtmlServer.renderToHtml(page, ctxFor({ route: listRoute, locale: "en" }));
    const detail = HtmlServer.renderToHtml(page, ctxFor({ route: detailRoute, locale: "cs" }));
    const edit = HtmlServer.renderToHtml(
      page,
      ctxFor({ route: { ...detailRoute, mode: "edit" }, locale: "en" }),
    );
    const rendered = await Effect.runPromise(
      Effect.all([list, detail, edit], { concurrency: 2 }).pipe(Effect.provide(testRunApi())),
    );
    expect(rendered[0]?.html).toContain("Limited liability company (s.r.o.)");
    expect(rendered[1]?.html).toContain("Společnost s ručením omezeným");
    expect(rendered[2]?.html).toContain('id="contact-legal-form-hint"');
    expect(rendered[2]?.html).toContain("Limited liability company (s.r.o.)");
    expect(rendered[2]?.html).toContain('value="112"');
    for (const { html } of rendered) {
      expect(html).toContain(SAMPLE_CONTACT.name);
      expect(html).not.toContain(">112<");
    }
  });

  test("contactAutosaveHandlers covers due, blur, confirm, settle, retry, reload, and guards", () => {
    const editRoute: Contacts.Route = {
      _tag: "Contact",
      ws: WS,
      id: ContactId.make(SAMPLE_CONTACT.id),
      mode: "edit",
    };
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const noWsCtx = { ...ctx, workspace: null };
    const initModel = Contacts.init(editRoute, ctx).model;
    const loaded = Contacts.update(
      initModel,
      Contacts.Message.LoadedDetail({ seq: 1, contact: SAMPLE_CONTACT, pending: [] }),
      ctx,
    ).model;
    expect(loaded.editor).not.toBeNull();

    // Edit name to schedule autosave
    const edited = Contacts.update(
      loaded,
      Contacts.Message.ChangedEditorField({ field: "name", value: "Nordic Craft Updated" }),
      ctx,
    ).model;
    const seq1 = edited.editor?.autosave.seq ?? 0;

    // AutosaveDue -> triggers save
    const due = Contacts.update(edited, Contacts.Message.AutosaveDue({ seq: seq1 }), ctx);
    expect(due.commands?.length).toBe(1);

    // AutosaveConfirmed -> updates revision and detail
    const confirmed = Contacts.update(
      due.model,
      Contacts.Message.AutosaveConfirmed({
        seq: seq1,
        contact: { ...SAMPLE_CONTACT, name: "Nordic Craft Updated", revision: 3 },
      }),
      ctx,
    );
    expect(confirmed.model.editor?.revision).toBe(3);
    expect(confirmed.model.editor?.autosave.status._tag).toBe("Saved");

    // Edit again and flush on BlurredEditor
    const edited2 = Contacts.update(
      confirmed.model,
      Contacts.Message.ChangedEditorField({ field: "phone", value: "+420 999 888 777" }),
      ctx,
    ).model;
    const blurred = Contacts.update(edited2, Contacts.Message.BlurredEditor(), ctx);
    expect(blurred.commands?.length).toBe(1);
    const seq2 = blurred.model.editor?.autosave.seq ?? 0;

    // AutosaveSettled with failure
    const failOutcome = {
      _tag: "Failed",
      error: failureFromUnknown(new Error("offline")),
    } as const;
    const settled = Contacts.update(
      blurred.model,
      Contacts.Message.AutosaveSettled({
        seq: seq2,
        outcome: failOutcome,
      }),
      ctx,
    );
    expect(settled.model.editor?.autosave.status._tag).toBe("Failed");

    // ClickedRetryAutosave
    const retried = Contacts.update(settled.model, Contacts.Message.ClickedRetryAutosave(), ctx);
    expect(retried.commands?.length).toBe(1);

    // ClickedReloadAutosave
    const reloaded = Contacts.update(settled.model, Contacts.Message.ClickedReloadAutosave(), ctx);
    expect(reloaded.commands?.length).toBe(1);

    // Guard paths with workspace: null
    expect(
      Contacts.update(edited, Contacts.Message.AutosaveDue({ seq: seq1 }), noWsCtx).commands ?? [],
    ).toHaveLength(0);
    expect(
      Contacts.update(edited, Contacts.Message.BlurredEditor(), noWsCtx).commands ?? [],
    ).toHaveLength(0);
    expect(
      Contacts.update(
        due.model,
        Contacts.Message.AutosaveConfirmed({ seq: seq1, contact: SAMPLE_CONTACT }),
        noWsCtx,
      ).commands ?? [],
    ).toHaveLength(0);
    expect(
      Contacts.update(
        blurred.model,
        Contacts.Message.AutosaveSettled({
          seq: seq2,
          outcome: failOutcome,
        }),
        noWsCtx,
      ).commands ?? [],
    ).toHaveLength(0);
    expect(
      Contacts.update(settled.model, Contacts.Message.ClickedRetryAutosave(), noWsCtx).commands ??
        [],
    ).toHaveLength(0);
    expect(
      Contacts.update(settled.model, Contacts.Message.ClickedReloadAutosave(), noWsCtx).commands ??
        [],
    ).toHaveLength(0);
  });

  test("renders Browse address books alongside New contact in the page header", async () => {
    const route: Contacts.Route = { _tag: "Contacts", ws: WS, query: {} };
    const ContactsPage = definePage("ContactsHeaderFixture", {
      ...Contacts,
      init(initialRoute, ctx) {
        return { model: Contacts.init(initialRoute, ctx).model };
      },
    });
    const writableCtx = ctxFor({ route, locale: "en" });
    if (writableCtx.workspace === null) throw new Error("Missing test workspace");
    const readonlyCtx = {
      ...writableCtx,
      workspace: { ...writableCtx.workspace, role: "accountant" as const },
    };
    const writableRender = HtmlServer.renderToHtml(ContactsPage, writableCtx);
    const readonlyRender = HtmlServer.renderToHtml(ContactsPage, readonlyCtx);
    const [writableRendered, readonlyRendered] = await Effect.runPromise(
      Effect.all([writableRender, readonlyRender], { concurrency: 2 }).pipe(
        Effect.provide(testRunApi()),
      ),
    );

    const headerOf = (html: string): string => {
      const match = HEADER_RE.exec(html);
      expect(match).not.toBeNull();
      return match?.[0] ?? "";
    };

    const writableHeader = headerOf(writableRendered.html);
    expect(writableHeader).toMatch(HEADER_ACTIONS_ORDER_RE);
    expect(writableRendered.html).not.toContain('aria-label="Browse address books"');

    const readonlyHeader = headerOf(readonlyRendered.html);
    expect(readonlyHeader).toContain("Browse address books");
    expect(readonlyHeader).not.toContain("New contact");
  });

  test("contact detail requests related expenses filtered by supplierContactId", async () => {
    const contactId = ContactId.make("0193a000-0000-7000-8000-000000000202");
    const route: Contacts.Route = { _tag: "Contact", ws: WS, id: contactId, mode: "view" };
    const ctx = ctxFor({ route, locale: "en" });
    const initialized = Contacts.init(route, ctx);
    const expensesCmd = initialized.commands?.[2];
    if (expensesCmd?._tag !== "Effect") {
      throw new Error("Expected ContactsRelatedExpenses command");
    }
    const queries: Array<unknown> = [];
    const reply = await Effect.runPromise(
      expensesCmd.effect.pipe(
        Effect.provide(
          testRunApi({
            store: {
              list: (req) => {
                queries.push({ collection: req.collection, query: req.query });
                return Effect.succeed({
                  value: { items: [], nextCursor: null },
                  source: "server",
                  pending: [],
                });
              },
            },
          }),
        ),
      ),
    );
    expect(reply._tag).toBe("LoadedRelatedExpenses");
    expect(queries).toEqual([
      { collection: "expenses", query: { supplierContactId: contactId, limit: 25 } },
    ]);
  });
});
