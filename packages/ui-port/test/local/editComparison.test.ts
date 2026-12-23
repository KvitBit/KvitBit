import { describe, expect, test } from "bun:test";
import { ContactId, ContactView, DocumentView } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { choose, compareEdit, EditReview, validEdit } from "../../src/local/editComparison";
import type { Intent } from "../../src/local/schema";
import { USER, WS, WS2 } from "./support";

const id = ContactId.make("01937c7a-0000-7000-8000-000000000109");
const contact = {
  id,
  revision: 1,
  archived: false,
  name: "Acme",
  roles: ["customer", "supplier"] as const,
  ico: null,
  dic: null,
  legalForm: null,
  phone: "100",
  note: null,
  billingEmails: ["accounts@example.org"],
  address: { street: null, city: "Prague", postalCode: null, country: "CZ" },
  defaults: { language: "cs" as const, dueDays: 14 },
  registryFetchedAt: null,
};
const queued: Intent = {
  id: "intent",
  requestKey: "key",
  kind: "contacts.update",
  target: { _tag: "Server", id },
  scope: { _tag: "Workspace", workspaceId: WS, userId: USER },
  aggregate: "contact:" + id,
  expectedRevision: 1,
  attempts: 1,
  firstSentAt: null,
  createdAt: 1,
  seq: 0,
  state: { _tag: "Stale", reason: "revisionChanged" },
  base: contact,
  payload: { phone: "200" },
};
const latest = ContactView.make({
  ...contact,
  revision: 2,
  billingEmails: ["other@example.org"],
  defaults: { language: "en", dueDays: 14 },
});
const review = (intent: Intent, view: ContactView | DocumentView = latest) =>
  Option.getOrThrow(Schema.decodeUnknownOption(EditReview)(compareEdit(intent, WS, view)));

describe("contact review", () => {
  test("preserves independent edits from a full form and excludes server metadata", () => {
    const result = review({
      ...queued,
      payload: {
        phone: "200",
        billingEmails: contact.billingEmails,
        defaults: { language: "cs", dueDays: 30 },
        roles: ["supplier", "customer"],
      },
    });
    expect(result.suggested).toEqual({
      name: "Acme",
      ico: null,
      dic: null,
      legalForm: null,
      note: null,
      phone: "200",
      billingEmails: ["other@example.org"],
      defaults: { language: "en", dueDays: 30 },
      roles: contact.roles,
      address: contact.address,
    });
    expect(Arr.every(result.groups, (group) => !group.conflict)).toBe(true);
    expect(Arr.some(result.groups, (group) => group.key === "roles")).toBe(false);
    expect(result).toMatchObject({
      revision: 2,
      workspaceId: WS,
      userId: USER,
      id,
      intentId: "intent",
      requestKey: "key",
    });
  });
  test("keeps a recipient list atomic and applies only selected groups", () => {
    const result = review({
      ...queued,
      payload: { phone: null, billingEmails: ["mine@example.org"] },
    });
    expect(result.groups).toContainEqual({
      key: "billingEmails",
      fields: ["billingEmails"],
      original: "accounts@example.org",
      mine: "mine@example.org",
      latest: "other@example.org",
      conflict: true,
    });
    expect(choose(result, ["billingEmails", "unknown"])).toMatchObject({
      phone: null,
      billingEmails: ["other@example.org"],
    });
    expect(choose(result, [])).toMatchObject({ phone: null, billingEmails: ["mine@example.org"] });
  });
  test("preserves explicit reset and nested address edits", () => {
    const result = review({
      ...queued,
      payload: { defaults: { language: "cs" }, address: { city: "Brno" } },
    });
    expect(result.suggested).toMatchObject({ address: { city: "Brno", country: "CZ" } });
    expect(result.suggested).toHaveProperty("defaults", { language: "en" });
    expect(choose(result, ["billing"])).toHaveProperty("defaults", { language: "en", dueDays: 14 });
  });
  test("missing or mismatched history requires a choice for each divergent submitted group", () => {
    const { base: _, ...legacy } = queued;
    for (const intent of [legacy, { ...queued, expectedRevision: 3 }]) {
      expect(review(intent).groups).toEqual([
        {
          key: "phone",
          fields: ["phone"],
          original: null,
          mine: "200",
          latest: "100",
          conflict: true,
        },
      ]);
    }
    expect(review({ ...legacy, payload: { phone: "100" } }).groups).toEqual([]);
  });
  test("a changed legal identifier needs confirmation before applying a different edit", () => {
    const result = review(queued, ContactView.make({ ...latest, ico: "12345678" }));
    expect(Arr.some(result.groups, (group) => group.key === "phone" && group.conflict)).toBe(true);
    expect(choose(result, ["phone"])).toMatchObject({ phone: "100", ico: "12345678" });
  });
  test("review removing a role against a concurrent billing change", () => {
    const result = review({ ...queued, payload: { roles: ["supplier"] } });
    expect(Arr.some(result.groups, (group) => group.key === "roles" && group.conflict)).toBe(true);
    expect(choose(result, ["roles"])).toHaveProperty("roles", contact.roles);
  });
  test("rejects archived, remote, wrong target, wrong scope, non-stale and non-edit rows", () => {
    for (const change of [
      { archived: true },
      {
        remote: {
          bookId: "b1",
          uid: "external",
          uidSynthetic: false,
          particularsAt: null,
          missingAt: null,
        },
      },
      { id: ContactId.make("01937c7a-0000-7000-8000-000000000199") },
    ]) {
      expect(compareEdit(queued, WS, ContactView.make({ ...latest, ...change }))).toBeNull();
    }
    expect(compareEdit(queued, WS2, latest)).toBeNull();
    expect(compareEdit({ ...queued, state: { _tag: "Queued" } }, WS, latest)).toBeNull();
    expect(compareEdit({ ...queued, kind: "contacts.create" }, WS, latest)).toBeNull();
    expect(
      compareEdit({ ...queued, target: { _tag: "Pending", intentId: "create" } }, WS, latest),
    ).toBeNull();
  });
  test("rejects unknown and invalid fields at each level", () => {
    for (const payload of [
      { id },
      { archived: false },
      { name: " " },
      { billingEmails: ["bad"] },
      { roles: [] },
      { defaults: { dueDays: "bad" } },
      { address: { country: "cz" } },
      { address: { unknown: true } },
      { defaults: { alien: 1 } },
    ]) {
      expect(validEdit("contacts.update", payload)).toBe(false);
      expect(compareEdit({ ...queued, payload }, WS, latest)).toBeNull();
    }
  });
});

const line = { description: "Hours", quantity: "2", unit: "h", unitPrice: "100", vat: "standard" };
const serverLine = (quantity: string, unitPrice: string) => ({
  description: "Hours",
  quantity,
  unit: "h",
  unitPrice,
  treatment: "standard",
  ratePercent: "21",
  item: null,
  deducts: null,
  id,
  amount: "200",
});
const money = { amount: "200", currency: "CZK" };
const doc = {
  id,
  kind: "invoice",
  status: "draft",
  number: null,
  locked: false,
  revision: 1,
  settlement: "unpaid",
  overdue: false,
  taxDocument: false,
  contact: {
    contactId: id,
    name: "Acme",
    ico: null,
    dic: null,
    legalForm: null,
    address: { street: null, city: null, postalCode: null, country: "CZ" },
    billingEmails: [],
  },
  issuer: {
    workspaceId: WS,
    name: "Studio",
    ico: null,
    dic: null,
    address: { street: null, city: null, postalCode: null, country: "CZ" },
    registerEntry: null,
    email: null,
    phone: null,
    web: null,
    regime: "vat_payer",
    bankAccount: null,
  },
  dates: { issuedOn: "2026-01-01", taxableSupplyOn: null, dueOn: "2026-01-15" },
  paymentMethod: "bank_transfer",
  lines: [serverLine("2", "100")],
  totals: {
    buckets: [],
    net: money,
    vat: money,
    roundingAdjustment: money,
    gross: money,
    vatCzk: null,
  },
  fx: null,
  statutoryNotes: [],
  paymentQr: null,
  related: [],
  share: null,
  deliveries: [],
};
const documentView = (value: Schema.Json) =>
  Option.getOrThrow(Schema.decodeOption(Schema.toCodecJson(DocumentView))(value));
const current = documentView({ ...doc, revision: 2, lines: [serverLine("2", "120")] });
const edit: Intent = {
  ...queued,
  kind: "documents.editDraft",
  base: doc,
  payload: { lines: [{ ...line, quantity: "3" }] },
};

describe("draft review", () => {
  test("quantity versus price requires a whole-line decision", () => {
    const result = review(edit, current);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ key: "lines", conflict: true });
    expect(result.groups[0]?.original).toContain("100");
    expect(result.groups[0]?.latest).toContain("120");
    expect(result.suggested).toHaveProperty("lines", [{ ...line, quantity: "3" }]);
    expect(choose(result, ["lines"])).toHaveProperty("lines", [{ ...line, unitPrice: "120" }]);
  });
  test("changes to financial context require review before using a new quantity", () => {
    const other = documentView({ ...doc, revision: 2, pricesIncludeVat: true });
    const result = review(edit, other);
    expect(Arr.some(result.groups, (group) => group.key === "lines" && group.conflict)).toBe(true);
    expect(choose(result, ["lines"])).toMatchObject({ lines: [line], pricesIncludeVat: true });
  });
  test("reorder and delete of otherwise identical entries do not match lines by position", () => {
    const base = { ...doc, lines: [serverLine("2", "100"), serverLine("3", "100")] };
    const reordered = documentView({
      ...doc,
      revision: 2,
      lines: [serverLine("3", "100"), serverLine("2", "100")],
    });
    const result = review({ ...edit, base, payload: { lines: [line] } }, reordered);
    expect(result.groups[0]?.conflict).toBe(true);
    expect(result.suggested).toHaveProperty("lines", [line]);
    expect(choose(result, ["lines"])).toHaveProperty("lines", [{ ...line, quantity: "3" }, line]);
  });
  test("equivalent decimals preserve remote prices and unknown document terms can be omitted", () => {
    const result = review(
      { ...edit, payload: { lines: [{ ...line, quantity: "2.00" }], note: "mine" } },
      current,
    );
    expect(result.suggested).toHaveProperty("lines", [{ ...line, unitPrice: "120" }]);
    expect(
      Option.getOrThrow(Arr.findFirst(result.groups, (group) => group.key === "note")),
    ).toMatchObject({
      conflict: true,
      original: null,
      latest: null,
    });
    expect(choose(result, ["note"])).not.toHaveProperty("note");
  });
  test("absent lump-sum quantities and units converge without replacing the remote price", () => {
    const base = { ...doc, lines: [{ ...serverLine("2", "100"), quantity: null, unit: null }] };
    const changed = documentView({
      ...base,
      revision: 2,
      lines: [{ ...serverLine("2", "120"), quantity: null, unit: null }],
    });
    const result = review(
      {
        ...edit,
        base,
        payload: { lines: [{ description: "Hours", unitPrice: "100", vat: "standard" }] },
      },
      changed,
    );
    expect(result.suggested).toHaveProperty("lines", [
      { ...line, quantity: null, unit: null, unitPrice: "120" },
    ]);
  });
  test("rejects lifecycle transitions, malformed snapshots and non-draft fields", () => {
    for (const change of [
      { locked: true },
      { status: "issued" },
      { kind: "credit_note" },
      { issuer: { ...doc.issuer, workspaceId: WS2 } },
    ]) {
      expect(compareEdit(edit, WS, documentView({ ...doc, ...change }))).toBeNull();
    }
    for (const payload of [
      { number: "1" },
      { refreshParties: true },
      { lines: [] },
      { lines: [{ ...line, id }] },
      { lines: [{ unitPrice: "abc" }] },
    ]) {
      expect(validEdit("documents.editDraft", payload)).toBe(false);
      expect(compareEdit({ ...edit, payload }, WS, current)).toBeNull();
    }
  });
});
