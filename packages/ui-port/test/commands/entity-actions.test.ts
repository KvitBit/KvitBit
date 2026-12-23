import { describe, expect, test } from "bun:test";
import {
  ContactId,
  CurrencyCode,
  DocumentSummary,
  IsoDate,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import type { LocalSnapshot } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Str from "effect/String";

import {
  type Entry,
  matches,
  type PaletteItem,
  type PaletteRecord,
  paletteIndex,
  parseQuery,
  recordActions,
  recordEntries,
  searchPalette,
} from "../../src/commands";
import {
  asRole,
  CONTACT,
  DOC,
  documentSubject,
  draft,
  EXPENSE,
  ITEM,
  SLUG,
  WS2,
  workspaceContext,
} from "./support";

const docRow = (
  status: DocumentSummary["status"],
  settlement: DocumentSummary["settlement"] = "unpaid",
) => ({
  id: DOC,
  number: status === "draft" ? null : "2026-0042",
  kind: "invoice" as const,
  status,
  locked: false,
  settlement,
  overdue: false,
  revision: 1,
  issuedOn: IsoDate.make("2026-12-01"),
  dueOn: IsoDate.make("2026-12-15"),
  contact: { id: CONTACT, name: "Řezník s.r.o." },
  total: { amount: BigDecimal.fromStringUnsafe("1210"), currency: CurrencyCode.make("CZK") },
});

const snapshotWith = (status: DocumentSummary["status"]): LocalSnapshot => ({
  contacts: [
    {
      id: CONTACT,
      name: "Řezník s.r.o.",
      roles: ["customer"],
      ico: "27074358",
      dic: null,
      legalForm: null,
      address: { street: null, city: null, postalCode: null, country: "CZ" },
      billingEmails: ["fakturace@reznik.cz"],
      phone: null,
      note: null,
      archived: false,
      registryFetchedAt: null,
      revision: 1,
      defaults: {},
    },
    {
      id: ContactId.make("not-a-uuid", { disableChecks: true }),
      name: "Broken row",
      roles: ["customer"],
      ico: null,
      dic: null,
      legalForm: null,
      address: { street: null, city: null, postalCode: null, country: "CZ" },
      billingEmails: [],
      phone: null,
      note: null,
      archived: false,
      registryFetchedAt: null,
      revision: 1,
      defaults: {},
    },
  ],
  documents: [DocumentSummary.make(docRow(status))],
  expenses: [
    {
      id: EXPENSE,
      revision: 1,
      status: "complete",
      supplierContactId: null,
      supplierName: "Shell",
      supplierDocumentNumber: "FV-7",
      variableSymbol: null,
      issuedOn: null,
      total: BigDecimal.fromStringUnsafe("1000"),
      currency: CurrencyCode.make("CZK"),
      category: null,
      tags: ["palivo"],
      attachments: 0,
      settlement: "unpaid",
    },
  ],
  priceListItems: [
    {
      id: ITEM,
      name: "Hodina práce",
      description: null,
      unit: "h",
      unitPrice: BigDecimal.fromStringUnsafe("1000"),
      currency: CurrencyCode.make("CZK"),
      vat: null,
      archived: false,
      revision: 1,
    },
  ],
  pendingCreates: [
    { _tag: "Contact", intentId: "intent-1", input: { name: "Offline s.r.o." } },
    {
      _tag: "Document",
      intentId: "intent-2",
      input: { kind: "invoice", contact: CONTACT, lines: [{ description: "Konzultace" }] },
    },
  ],
  incomplete: [],
});

const recordOf = (item: PaletteItem | undefined): PaletteRecord => {
  if (item?._tag !== "Record") throw new Error("expected a record");
  return item.record;
};

describe("record entries", () => {
  test("decodes the snapshot into titled, detailed entries and skips undecodable rows", () => {
    const entries = recordEntries(snapshotWith("issued"), { copy: "cs", focus: null });
    expect(Arr.map(entries, (e) => [e.section, e.title, e.detail])).toEqual([
      ["contacts", "Řezník s.r.o.", "27074358 · fakturace@reznik.cz"],
      ["documents", "2026-0042", "Řezník s.r.o. · 2026-12-01"],
      ["expenses", "Shell", "FV-7"],
      ["priceListItems", "Hodina práce", "h"],
      ["contacts", "Offline s.r.o.", "Čeká na synchronizaci"],
      ["documents", "Nový koncept", "Čeká na synchronizaci"],
    ]);
  });

  test("a draft without a number is titled as a draft; the page's record is contextual", () => {
    const entries = recordEntries(snapshotWith("draft"), {
      copy: "en",
      focus: documentSubject(draft),
    });
    const doc = Arr.findFirst(entries, (e) => e.section === "documents");
    expect(doc._tag === "Some" && [doc.value.title, doc.value.context]).toEqual(["Draft", true]);
  });

  test("@ and # search the cached contacts and documents by name, IČO and number", () => {
    const index = paletteIndex({
      context: workspaceContext(),
      snapshot: snapshotWith("issued"),
      workspaces: [],
    });
    const options = { recents: [], limit: 0 };
    const contacts = searchPalette(index, "@reznik", options);
    expect(Arr.map(contacts, (g) => g.section)).toEqual(["contacts"]);
    expect(contacts[0]?.hits[0]?.entry.title).toBe("Řezník s.r.o.");
    const byIco = matches(index, parseQuery("@27074358"), []);
    expect(byIco[0]?.detail).toEqual([{ start: 0, end: 8 }]);
    const [doc] = matches(index, parseQuery("#0042"), []);
    expect(doc?.entry.key).toBe(`document:${DOC}`);
  });

  test("other Workspaces are offered for switching, the current one is not", () => {
    const index = paletteIndex({
      context: workspaceContext({ locale: "en" }),
      snapshot: null,
      workspaces: [
        { id: WS2, slug: WorkspaceSlug.make("beta"), name: "Beta", role: "member" },
        { id: workspaceContext().workspaceId ?? WS2, slug: SLUG, name: "Acme", role: "owner" },
      ],
    });
    const [hit] = matches(index, parseQuery("beta"), []);
    expect(hit?.entry.title).toBe("Switch to Beta");
    const keys = Arr.map(matches(index, parseQuery("acme"), []), (h) => h.entry.key);
    expect(Arr.filter(keys, Str.startsWith("workspace:"))).toEqual([]);
  });
});

describe("drill-down actions", () => {
  const actionsFor = (
    status: DocumentSummary["status"],
    role: "owner" | "accountant" = "owner",
  ) => {
    const index = paletteIndex({
      context: asRole(role),
      snapshot: snapshotWith(status),
      workspaces: [],
    });
    const [hit] = matches(index, parseQuery("#řezník"), []);
    const record = recordOf(hit?.entry.value);
    return Arr.map(recordActions(record, asRole(role)), (action) => action.spec.id);
  };

  test("a draft offers open, edit, issue and discard, not payment", () => {
    const ids = actionsFor("draft");
    expect(ids[0]).toBe("document.open");
    expect(ids).toEqual(
      expect.arrayContaining(["document.edit", "document.issue", "document.discardDraft"]),
    );
    expect(ids).not.toContain("document.recordPayment");
    expect(ids).not.toContain("document.cancel");
  });

  test("an issued invoice offers payment, sending and cancelling, not issuing", () => {
    const ids = actionsFor("issued");
    expect(ids).toEqual(
      expect.arrayContaining([
        "document.recordPayment",
        "document.send",
        "document.cancel",
        "document.correct",
      ]),
    );
    expect(ids).not.toContain("document.issue");
  });

  test("an accountant only reads", () => {
    const ids = actionsFor("issued", "accountant");
    expect(ids).toContain("document.open");
    expect(ids).not.toContain("document.cancel");
    expect(ids).not.toContain("document.recordPayment");
  });

  test("contacts, expenses and price list items drill down to their own commands", () => {
    const entries = recordEntries(snapshotWith("issued"), { copy: "cs", focus: null });
    const actions = (section: string) =>
      Arr.flatMap(
        Arr.filter(entries, (e) => e.section === section && e.value._tag === "Confirmed"),
        (e: Entry<PaletteRecord>) =>
          Arr.map(recordActions(e.value, workspaceContext()), (a) => a.spec.id),
      );
    expect(actions("contacts")).toEqual(
      expect.arrayContaining([
        "contact.open",
        "contact.edit",
        "contact.newInvoice",
        "contact.archive",
      ]),
    );
    expect(actions("expenses")).toEqual(["expense.open", "expense.edit", "expense.remove"]);
    expect(actions("priceListItems")).toEqual(["priceListItem.open", "priceListItem.archive"]);
  });

  test("a queued create has no actions until it syncs", () => {
    expect(
      recordActions({ _tag: "Pending", intentId: "i", kind: "Contact" }, workspaceContext()),
    ).toEqual([]);
  });
});
