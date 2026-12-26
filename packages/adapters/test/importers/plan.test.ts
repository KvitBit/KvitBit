import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import {
  inspectImportFiles,
  type PlanItem,
  planImport,
  readSourceFile,
  replacementProblem,
} from "../../src/importers";

const LINE =
  "<lines><line><name>Work</name><unit_price>100</unit_price><vat_rate>21</vat_rate></line></lines>";
const invoice = (fields: string, rest = LINE) =>
  `<invoice><subject_id>1</subject_id><currency>CZK</currency>${fields}${rest}</invoice>`;
const invoices = (...rows: ReadonlyArray<string>) => ({
  id: "invoices",
  name: "invoices.xml",
  content: `<invoices>${Arr.join("")(rows)}</invoices>`,
});
const csv = (id: string, ...rows: ReadonlyArray<string>) => ({
  id,
  name: `${id}.csv`,
  content: Arr.join("\n")(["name;ico;email", ...rows]),
});
const keys = (items: ReadonlyArray<PlanItem>) => Arr.map(items, ({ key }) => key);
/** The single item of a plan; undefined, which no expectation accepts, when there are others. */
const only = (items: ReadonlyArray<PlanItem>) => (items.length === 1 ? items[0] : undefined);

describe("rows a one-shot import drops stay recoverable", () => {
  test("an impossible date keeps its source text, and a correction makes the row valid", () => {
    const file = invoices(
      invoice("<id>10</id><number>A-1</number><issued_on>2026-11-31</issued_on>"),
    );
    // The existing endpoints still leave the row out.
    const { bundle } = inspectImportFiles({ provider: "fakturoid", files: [file] });
    expect(bundle.documents).toEqual([]);

    const item = only(planImport({ files: [file] }).items);
    expect(item).toMatchObject({
      key: "document:10",
      row: null,
      problem: { _tag: "InvalidField", field: "issuedOn", reason: "import.invalid_date" },
      source: { issuedOn: "2026-11-31" },
      label: { number: "A-1", date: null },
    });
    const edits = new Map([["document:10", { issuedOn: "2026-11-30" }]]);
    expect(only(planImport({ files: [file], edits }).items)).toMatchObject({
      problem: null,
      row: { issuedOn: "2026-11-30", dueOn: "2026-11-30" },
      source: { issuedOn: "2026-11-31" },
      label: { date: "2026-11-30" },
    });
  });

  test.each([
    ["document.unsupported_type", "<document_type>correction</document_type>", LINE],
    ["document.empty_lines", "", ""],
    [
      "import.tax_date_unsupported",
      "<taxable_fulfillment_due>2019-01-01</taxable_fulfillment_due>",
      LINE,
    ],
    ["import.invalid_line", "", Str.replace("100", "a lot")(LINE)],
  ])("%s", (reason, fields, lines) => {
    const file = invoices(
      invoice(`<id>10</id><number>A-1</number><issued_on>2026-01-02</issued_on>${fields}`, lines),
    );
    expect(only(planImport({ files: [file] }).items)).toMatchObject({
      row: null,
      problem: { _tag: "Unsupported", reason },
    });
  });

  test("payments with a bad date or amount become items of their document", () => {
    const payment = (id: string, on: string, amount: string) =>
      `<payment><id>${id}</id><paid_on>${on}</paid_on><amount>${amount}</amount></payment>`;
    const file = invoices(
      invoice(
        "<id>10</id><number>A-1</number><issued_on>2026-01-02</issued_on>",
        `${LINE}<payments>${payment("1", "2026-02-30", "5")}${payment("2", "2026-02-03", "5 Kč")}</payments>`,
      ),
    );
    const [, first, second] = planImport({ files: [file] }).items;
    expect(first).toMatchObject({
      key: "payment:10:1",
      parent: "document:10",
      problem: { field: "paidOn", reason: "import.invalid_date" },
    });
    expect(second).toMatchObject({
      key: "payment:10:2",
      problem: { field: "amount", reason: "import.invalid_amount" },
      source: { amount: "5 Kč" },
    });
  });
});

describe("item identity", () => {
  const jones = "Jones;;jones@example.test";
  const smith = "Smith;;smith@example.test";

  test("rows without an id keep their key when they move or the file changes", () => {
    const [first, second] = keys(planImport({ files: [csv("a", jones, smith)] }).items);
    expect(keys(planImport({ files: [csv("b", smith, "New;;", jones)] }).items)).toEqual(
      expect.arrayContaining([first, second]),
    );
    expect(
      keys(planImport({ files: [csv("a", "Jones;;other@example.test")] }).items),
    ).not.toContain(first);
  });

  test("the same row uploaded twice is one item, and a reused id with other content is not", () => {
    expect(planImport({ files: [csv("a", jones), csv("b", jones)] }).items).toHaveLength(1);
    const row = (number: string) =>
      invoice(`<id>10</id><number>${number}</number><issued_on>2026-01-02</issued_on>`);
    expect(
      keys(planImport({ files: [invoices(row("A-1"), row("A-1"), row("A-2"))] }).items),
    ).toEqual(["document:10", "document:10#2"]);
  });

  test("a document waits for its contact only when the contacts are imported", () => {
    const files = [
      {
        id: "s",
        name: "s.xml",
        content: "<subjects><subject><id>1</id><name>Acme</name></subject></subjects>",
      },
      invoices(invoice("<id>10</id><number>A-1</number><issued_on>2026-01-02</issued_on>")),
    ];
    const parentOf = (items: ReadonlyArray<PlanItem>) =>
      Arr.flatMap(items, (item) => (item.kind === "document" ? [item.parent] : []));
    expect(parentOf(planImport({ files }).items)).toEqual(["contact:1"]);
    const include = { contacts: false, documents: true, payments: true, expenses: true };
    expect(parentOf(planImport({ files, include }).items)).toEqual([null]);
  });
});

describe("source files", () => {
  const whole = invoices(
    invoice("<id>10</id><number>A-1</number><issued_on>2026-01-02</issued_on>"),
    invoice("<id>11</id><number>A-2</number><issued_on>2026-01-02</issued_on>"),
  );
  const contacts = csv("contacts", "Jones;;");

  test("a file cut inside a row keeps the rows before it and says it is incomplete", () => {
    const [before = ""] = Str.split("<number>A-2")(whole.content);
    const cut = readSourceFile({ ...whole, content: before });
    expect(cut).toMatchObject({ problem: "incomplete", contents: "invoices" });
    expect(Arr.map(cut.drafts.documents, ({ number }) => number)).toEqual(["A-1"]);
    expect(replacementProblem({ previous: cut, next: readSourceFile(whole) })).toBeNull();
  });

  test("a trailing comment does not make a file incomplete", () => {
    const content = `${whole.content}\n<!-- exported -->\n`;
    expect(readSourceFile({ ...whole, content }).problem).toBeNull();
  });

  test.each([
    ["empty", "  "],
    ["unrecognized", "hello"],
    ["empty", "<invoices></invoices>"],
  ] as const)("%s: %p", (problem, content) => {
    expect(readSourceFile({ name: "file.xml", content }).problem).toBe(problem);
  });

  test("a replacement has to hold the same kind of rows in the same format", () => {
    const previous = readSourceFile(whole);
    const next = readSourceFile(contacts);
    expect(replacementProblem({ previous, next })).toBe("wrong_contents");
    const unreadable = readSourceFile({ name: "x.txt", content: "hello" });
    expect(replacementProblem({ previous: unreadable, next })).toBeNull();
    expect(replacementProblem({ previous, next: unreadable })).toBe("unrecognized");
  });
});
