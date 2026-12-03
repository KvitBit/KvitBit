import { describe, expect, test } from "bun:test";
import { type AuditEntry, AuditEntryId, UserId } from "@kvitbit/domain/contract";
import { historyActionLabel, historyDetails } from "../../src/page/documents/history";

const repeatedIssueDate = /Issue date.*Issue date/;

const entry = (action: string, changes: AuditEntry["changes"]): AuditEntry => ({
  id: AuditEntryId.make("01a23173-2c76-7f99-a411-3005a88cfa01"),
  at: "2026-12-01T12:52:00Z",
  actor: {
    _tag: "Member",
    userId: UserId.make("01a23173-2c76-7f99-a411-3005a88cfa02"),
    channel: "web",
    client: null,
  },
  subject: { entity: "Document", id: "doc" },
  action,
  revision: 2,
  changes,
  reason: null,
});

describe("document history", () => {
  test("labels known actions per locale and falls back to the raw action", () => {
    expect(historyActionLabel("en", "document.create")).toBe("Document created");
    expect(historyActionLabel("cs", "document.send")).toBe("Doklad odeslán");
    expect(historyActionLabel("en", "document.future")).toBe("document.future");
  });

  test("a send lists its recipients and hides internal ids", () => {
    const send = entry("document.send", [
      { path: "delivery", before: null, after: "d-1" },
      { path: "purpose", before: null, after: "document" },
      { path: "to", before: null, after: "x@y.com, z@g.com" },
    ]);
    expect(historyDetails("en", send)).toBe("To x@y.com, z@g.com");
  });

  test("an edit shows each field from before to after once", () => {
    const edit = entry("document.edit", [
      { path: "note", before: "old", after: "new" },
      { path: "issuedOn", before: "2026-12-01", after: "2026-12-02" },
      { path: "given.issuedOn", before: null, after: "2026-12-02" },
      { path: "pricesIncludeVat", before: false, after: true },
      { path: "lines", before: [{ a: 1 }], after: [] },
    ]);
    const details = historyDetails("en", edit);
    expect(details).toContain("Note: old → new");
    expect(details).toContain("Issue date: ");
    expect(details).not.toMatch(repeatedIssueDate);
    expect(details).toContain("Prices include VAT: no → yes");
    expect(details).toContain("Lines changed");
  });
});
