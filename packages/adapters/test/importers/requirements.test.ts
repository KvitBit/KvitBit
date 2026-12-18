import { describe, expect, test } from "bun:test";
import {
  type ImportScopeRequirements,
  importExecuteRequirements,
  importInspectRequirements,
} from "../../src/importers";

const bundle = (parts: Partial<ImportScopeRequirements>): ImportScopeRequirements => ({
  contacts: [],
  documents: [],
  expenses: [],
  ...parts,
});
const doc = (cancelled: boolean, payments: ReadonlyArray<string> = []) => ({ cancelled, payments });
const expense = (payments: ReadonlyArray<string> = []) => ({ payments });
const contact = "c1";
const payment = "p1";

describe("import grant requirements", () => {
  test("an empty bundle needs no area", () => {
    expect(importInspectRequirements(bundle({}))).toEqual([]);
    expect(importExecuteRequirements({ bundle: bundle({}) })).toEqual([]);
  });

  test("a mixed bundle needs every area it previews or writes", () => {
    const mixed = bundle({
      contacts: [contact],
      documents: [doc(true, [payment])],
      expenses: [expense()],
    });
    expect(importInspectRequirements(mixed)).toEqual([
      "contact.read",
      "document.read",
      "payment.read",
      "expense.read",
    ]);
    expect(importExecuteRequirements({ bundle: mixed })).toEqual([
      "contact.write",
      "document.issue",
      "document.edit",
      "document.overrideNumber",
      "document.cancel",
      "payment.write",
      "expense.write",
    ]);
  });

  test("excluded parts drop their areas", () => {
    const mixed = bundle({
      contacts: [contact],
      documents: [doc(false)],
      expenses: [expense([payment])],
    });
    expect(
      importExecuteRequirements({
        bundle: mixed,
        include: { contacts: true, documents: false, payments: false, expenses: true },
      }),
    ).toEqual(["contact.write", "expense.write"]);
    expect(
      importExecuteRequirements({
        bundle: mixed,
        include: { contacts: false, documents: false, payments: true, expenses: true },
      }),
    ).toEqual(["payment.write", "expense.write"]);
  });
});
