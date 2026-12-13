import { describe, expect, test } from "bun:test";
import { ContactId, IsoDate } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import { type CachedList, CachePlanner } from "../../src/local";
import { projectList } from "../../src/local/projection";

const contactId = ContactId.make("018f0000-0000-7000-8000-000000000001");
const issueDate = IsoDate.make("2026-12-01");

const cached = (collection: CachedList["collection"], body: Schema.Json): CachedList => ({
  collection,
  key:
    collection === "priceListItems"
      ? CachePlanner.listKey({})
      : CachePlanner.listKey({ limit: 100 }),
  tag: null,
  body,
  ids: [],
  stale: true,
  storedAt: 0,
});

describe("projectList", () => {
  test("filters a complete contacts page with the server's folded text and role rules", () => {
    const list = cached("contacts", {
      items: [
        {
          id: "contact-a",
          name: "Žluťoučký kůň",
          ico: null,
          dic: null,
          billingEmails: [],
          roles: ["supplier"],
          archived: false,
        },
        {
          id: "contact-b",
          name: "Acme",
          ico: null,
          dic: null,
          billingEmails: [],
          roles: ["customer"],
          archived: false,
        },
      ],
      nextCursor: null,
    });

    expect(projectList("contacts", { text: "zlut", role: "supplier" }, list)).toEqual(
      Option.some({
        items: [
          {
            id: "contact-a",
            name: "Žluťoučký kůň",
            ico: null,
            dic: null,
            billingEmails: [],
            roles: ["supplier"],
            archived: false,
          },
        ],
        nextCursor: null,
      }),
    );
  });

  test("filters documents and expenses while preserving their default ordering", () => {
    const documents = cached("documents", {
      items: [
        {
          id: "document-a",
          kind: "invoice",
          number: "INV-1",
          status: "issued",
          settlement: "unpaid",
          overdue: true,
          contact: { id: contactId, name: "Acme" },
          issuedOn: "2026-12-01",
        },
        {
          id: "document-b",
          kind: "invoice",
          number: "INV-2",
          status: "draft",
          settlement: "unpaid",
          overdue: false,
          contact: { id: contactId, name: "Acme" },
          issuedOn: "2026-12-02",
        },
      ],
      nextCursor: null,
    });
    const expenses = cached("expenses", {
      items: [
        { id: "expense-a", status: "incomplete" },
        { id: "expense-b", status: "complete" },
      ],
      nextCursor: null,
    });

    expect(
      projectList(
        "documents",
        { status: "issued", contact: contactId, from: issueDate, text: "INV" },
        documents,
      ),
    ).toEqual(
      Option.some({
        items: [
          {
            id: "document-a",
            kind: "invoice",
            number: "INV-1",
            status: "issued",
            settlement: "unpaid",
            overdue: true,
            contact: { id: contactId, name: "Acme" },
            issuedOn: "2026-12-01",
          },
        ],
        nextCursor: null,
      }),
    );
    expect(projectList("expenses", { incomplete: true }, expenses)).toEqual(
      Option.some({
        items: [{ id: "expense-a", status: "incomplete" }],
        nextCursor: null,
      }),
    );
  });

  test("projects the active price list and declines incomplete or paginated results", () => {
    const prices = cached("priceListItems", [
      { id: "item-a", name: "Travel", description: "Air fare", archived: false },
      { id: "item-b", name: "Consulting", description: null, archived: false },
    ]);
    const incomplete = cached("contacts", {
      items: [],
      nextCursor: "more",
    });

    expect(projectList("priceListItems", { text: "air" }, prices)).toEqual(
      Option.some([{ id: "item-a", name: "Travel", description: "Air fare", archived: false }]),
    );
    expect(projectList("priceListItems", { includeArchived: true }, prices)).toEqual(Option.none());
    expect(projectList("contacts", { text: "x" }, incomplete)).toEqual(Option.none());
    expect(projectList("priceListItems", { text: "air" }, cached("contacts", []))).toEqual(
      Option.none(),
    );
  });

  test("declines results that would require a synthesized cursor", () => {
    const list = cached("expenses", {
      items: [
        { id: "expense-a", status: "incomplete" },
        { id: "expense-b", status: "incomplete" },
      ],
      nextCursor: null,
    });

    expect(projectList("expenses", { incomplete: true, limit: 1 }, list)).toEqual(Option.none());
  });

  test("keeps limit-only projection field-agnostic and honors the server default limit", () => {
    const list = cached("contacts", {
      items: Arr.makeBy(51, (index) => ({ id: `contact-${index}` })),
      nextCursor: null,
    });

    expect(projectList("contacts", { limit: 100 }, list)).toEqual(Option.some(list.body));
    expect(projectList("contacts", {}, list)).toEqual(Option.none());
  });
});
