import { expect, test } from "bun:test";
import { type ImportSelection, importReport, toggleImportCategory } from "../../src/view-models";

test("turning off contacts removes dependent documents and payments", () => {
  const selection: ImportSelection = {
    contacts: true,
    documents: true,
    payments: true,
    expenses: false,
  };
  expect(toggleImportCategory(selection, "contacts")).toEqual({
    contacts: false,
    documents: false,
    payments: false,
    expenses: false,
  });
  expect(toggleImportCategory({ ...selection, expenses: true }, "contacts")).toEqual({
    contacts: false,
    documents: false,
    payments: true,
    expenses: true,
  });
});

test("import report localizes reasons and quotes untrusted spreadsheet cells", () => {
  const report = importReport(
    [
      {
        entity: "document",
        externalId: '=HYPERLINK("https://example.test")',
        contactName: 'Novák, "a syn"',
        code: "document.empty_lines",
        message: "Missing line items",
      },
    ],
    "cs",
  );
  expect(report).toBe(
    `"Číslo dokladu","Kontakt","Datum","Celkem","Důvod"\r\n"'=HYPERLINK(""https://example.test"")","Novák, ""a syn""","","","Chybí položky dokladu"`,
  );
});
