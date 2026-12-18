import { describe, expect, test } from "bun:test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { Action, SCOPE_AREAS, Scope, ScopeArea } from "../src/index";

describe("scopes", () => {
  test("there are exactly twelve scope areas", () => {
    expect(SCOPE_AREAS).toHaveLength(12);
    expect(ScopeArea.literals).toEqual([
      "workspace",
      "members",
      "contacts",
      "catalog",
      "documents",
      "payments",
      "expenses",
      "templates",
      "reports",
      "share",
      "notifications",
      "webhooks",
    ]);
  });
  test("core scopes are <area>:<level>", () => {
    for (const area of SCOPE_AREAS) {
      for (const level of ["read", "write"]) {
        expect(Schema.is(Scope)(`${area}:${level}`)).toBe(true);
      }
    }
  });
  test.each(["kvitbit:documents:read", "documents:admin", "invoices:read", "documents", ""])(
    "rejects %p",
    (s) => {
      expect(Schema.decodeUnknownExit(Scope)(s).pipe(Exit.isFailure)).toBe(true);
    },
  );
  test("Action is a closed union without duplicates", () => {
    expect(new Set(Action.literals).size).toBe(Action.literals.length);
    expect(Schema.is(Action)("member.manageAdmins")).toBe(true);
    expect(Schema.is(Action)("webhook.read")).toBe(true);
    expect(Schema.is(Action)("webhook.manage")).toBe(true);
    expect(Schema.is(Action)("notification.read")).toBe(true);
    expect(Schema.is(Action)("notification.write")).toBe(true);
    expect(Schema.is(Action)("document.delete")).toBe(false);
  });
});
