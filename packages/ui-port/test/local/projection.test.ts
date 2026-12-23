import { describe, expect, test } from "bun:test";
import { ContactId, IsoDate } from "@kvitbit/domain/contract";
import { pragueDate } from "@kvitbit/domain/engines";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import { type CachedList, CachePlanner } from "../../src/local";
import { projectList, projectPages } from "../../src/local/projection";

const contactId = ContactId.make("018f0000-0000-7000-8000-000000000001");
const issueDate = IsoDate.make("2026-12-01");

const cached = (collection: CachedList["collection"], body: Schema.Json): CachedList => ({
  collection,
  key:
    collection === "priceListItems"
      ? CachePlanner.listKey({})
      : CachePlanner.listKey({ limit: 100 }),
  tag: null,
  validForDate: collection === "documents" ? pragueDate(0) : null,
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

describe("projectPages", () => {
  const now = Date.parse("2026-12-13T12:00:00Z");
  const contact = (id: string, name: string) => ({
    id,
    name,
    ico: null,
    dic: null,
    billingEmails: [],
    roles: ["supplier"],
    archived: false,
  });
  const first: CachedList = {
    collection: "contacts",
    key: CachePlanner.listKey({ limit: 100 }),
    tag: "contact-v1",
    body: { items: [contact("a", "Acme One"), contact("b", "Beta")], nextCursor: "opaque-1" },
    ids: ["a", "b"],
    stale: false,
    storedAt: now,
  };
  const second: CachedList = {
    collection: "contacts",
    key: CachePlanner.listKey({ limit: 100, cursor: "opaque-1" }),
    tag: "contact-v1",
    body: { items: [contact("c", "Acme Two")], nextCursor: null },
    ids: ["c"],
    stale: false,
    storedAt: now,
  };

  test("filters a complete multi-page chain and advances only with a local offset", () => {
    const indexes = new Map();
    const firstPage = projectPages(
      indexes,
      "contacts",
      { text: "acme", limit: 1 },
      [first, second],
      {
        complete: true,
        offset: 0,
        cacheKey: "scope/contacts/pages-v1",
        now,
      },
    );
    expect(firstPage).toEqual(
      Option.some({
        body: { items: [contact("a", "Acme One")], nextCursor: null },
        nextLocalOffset: 1,
        stale: false,
      }),
    );

    const nextPage = projectPages(
      indexes,
      "contacts",
      { text: "acme", limit: 1 },
      [first, second],
      {
        complete: true,
        offset: 1,
        cacheKey: "scope/contacts/pages-v1",
        now,
      },
    );
    expect(nextPage).toEqual(
      Option.some({
        body: { items: [contact("c", "Acme Two")], nextCursor: null },
        stale: false,
      }),
    );
    expect(indexes.size).toBe(1);
  });

  test("refuses an incomplete or stale chain and never invents an empty archived-price result", () => {
    expect(
      projectPages(new Map(), "contacts", { text: "missing", limit: 10 }, [first], {
        complete: false,
        offset: 0,
        cacheKey: "scope/contacts/partial",
        now,
      }),
    ).toEqual(Option.none());
    expect(
      projectPages(
        new Map(),
        "contacts",
        { text: "acme", limit: 10 },
        [{ ...second, stale: true }],
        {
          complete: true,
          offset: 0,
          cacheKey: "scope/contacts/stale",
          now,
        },
      ),
    ).toEqual(Option.none());
    expect(
      projectPages(
        new Map(),
        "priceListItems",
        { includeArchived: true },
        [cached("priceListItems", [])],
        {
          complete: true,
          offset: 0,
          cacheKey: "scope/prices",
          now,
        },
      ),
    ).toEqual(Option.none());
  });

  test("missing indexed fields remain an unavailable projection instead of an empty result", () => {
    const incompleteContact: CachedList = {
      ...first,
      key: CachePlanner.listKey({ limit: 100 }),
      body: { items: [{ id: "unknown-role", archived: false }], nextCursor: null },
      ids: ["unknown-role"],
    };
    expect(
      projectPages(new Map(), "contacts", { role: "supplier", limit: 10 }, [incompleteContact], {
        complete: true,
        offset: 0,
        cacheKey: "scope/contacts/missing-roles",
        now,
      }),
    ).toEqual(Option.none());

    const incompleteDocument: CachedList = {
      ...first,
      collection: "documents",
      key: CachePlanner.listKey({ limit: 100 }),
      body: {
        items: [
          {
            id: "document-a",
            kind: "invoice",
            status: "issued",
            settlement: "unpaid",
            overdue: false,
            issuedOn: "2026-12-01",
            number: "INV-1",
            contact: { name: "Acme" },
          },
        ],
        nextCursor: null,
      },
      ids: ["document-a"],
    };
    expect(
      projectPages(
        new Map(),
        "documents",
        { contact: contactId, limit: 10 },
        [incompleteDocument],
        {
          complete: true,
          offset: 0,
          cacheKey: "scope/documents/missing-contact-id",
          now,
        },
      ),
    ).toEqual(Option.none());
  });
});

test("indexed filters preserve server order and distinguish unknown fields from no matches", () => {
  const options = { complete: true, offset: 0, cacheKey: "docs", now: 0 };
  const doc = {
    kind: "invoice",
    status: "issued",
    settlement: "unpaid",
    overdue: true,
    number: "INV-1",
    contact: { id: contactId, name: "Acme" },
    issuedOn: issueDate,
  };
  const other = { ...doc, number: "INV-2", overdue: false };
  const docs = { ...cached("documents", { items: [other, doc], nextCursor: null }), stale: false };
  const indexes = new Map();
  const match = projectPages(
    indexes,
    "documents",
    {
      kind: "invoice",
      status: "issued",
      settlement: "unpaid",
      overdue: true,
      contact: contactId,
      from: issueDate,
      to: issueDate,
      text: "acm",
    },
    [docs],
    options,
  );
  expect(match).toEqual(Option.some({ body: { items: [doc], nextCursor: null }, stale: false }));
  expect(projectPages(indexes, "documents", { text: "absent" }, [docs], options)).toEqual(
    Option.some({ body: { items: [], nextCursor: null }, stale: false }),
  );
  const missing = { ...cached("documents", { items: [{}], nextCursor: null }), stale: false };
  expect(projectPages(new Map(), "documents", { overdue: true }, [missing], options)).toEqual(
    Option.none(),
  );
  const price = { name: "Čaj", archived: false, description: null };
  const prices = { ...cached("priceListItems", [price]), stale: false };
  expect(projectPages(new Map(), "priceListItems", { text: "caj" }, [prices], options)).toEqual(
    Option.some({ body: [price], stale: false }),
  );
  const expenses = {
    ...cached("expenses", { items: [{ status: "complete" }], nextCursor: null }),
    stale: false,
  };
  expect(projectPages(new Map(), "expenses", { incomplete: true }, [expenses], options)).toEqual(
    Option.some({ body: { items: [], nextCursor: null }, stale: false }),
  );
});

test("screen queries omit undefined fields from price-list filtering and indexing", () => {
  const price = { name: "Consulting", archived: false, description: null };
  const page = { ...cached("priceListItems", [price]), stale: false };
  const query = { text: "Cons", includeArchived: undefined };
  expect(projectList("priceListItems", query, page)).toEqual(Option.some([price]));
  expect(
    projectPages(new Map(), "priceListItems", query, [page], {
      complete: true,
      offset: 0,
      cacheKey: "prices",
      now: 0,
    }),
  ).toEqual(Option.some({ body: [price], stale: false }));
});
