import { describe, expect, test } from "bun:test";
import { BankMovementId, DocumentId, WorkspaceSlug } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { breadcrumbs, type Crumb, type Route, Routes } from "../../src/view-models";

const ws = WorkspaceSlug.make("acme");

const trail = (route: Route) =>
  Arr.map(breadcrumbs(route), (crumb: Crumb) => [
    Option.match(crumb.label, { onNone: () => "<workspace>", onSome: (label) => label.key }),
    Option.match(crumb.route, { onNone: () => null, onSome: (r) => Routes.toPath(r, "/") }),
  ]);

describe("breadcrumbs", () => {
  test("outside a Workspace there is no trail", () => {
    expect(breadcrumbs({ _tag: "Account", tab: "profile" })).toEqual([]);
  });

  test("the Dashboard is the Workspace itself", () => {
    expect(trail({ _tag: "Dashboard", ws })).toEqual([["<workspace>", null]]);
  });

  test("a document detail links back to the list and the Workspace", () => {
    const id = DocumentId.make("01a23173-2c76-7f99-a411-3005a88cfa08");
    expect(trail({ _tag: "Document", ws, id, tab: "history" })).toEqual([
      ["<workspace>", "/w/acme"],
      ["shell.nav.documents", "/w/acme/documents"],
    ]);
  });

  test("settings end at the open section", () => {
    expect(trail({ _tag: "Settings", ws, section: "team" })).toEqual([
      ["<workspace>", "/w/acme"],
      ["shell.nav.settings", "/w/acme/settings/issuing-entity"],
      ["settings.nav.team", null],
    ]);
  });

  test("a bank movement detail links back to the list and the Workspace", () => {
    const id = BankMovementId.make("01a23173-2c76-7f99-a411-3005a88cfa08");
    expect(trail({ _tag: "BankMovement", ws, id })).toEqual([
      ["<workspace>", "/w/acme"],
      ["shell.nav.bankMovements", "/w/acme/bank-movements"],
    ]);
  });

  test("list, editor and section routes end at the current page", () => {
    const routes: ReadonlyArray<Route> = [
      { _tag: "Documents", ws, query: { status: "draft" } },
      { _tag: "DocumentNew", ws, kind: "proforma" },
      { _tag: "BankMovements", ws, query: { status: "unmatched" } },
      { _tag: "ContactNew", ws },
      { _tag: "ExpenseNew", ws },
      { _tag: "TemplateNew", ws, tab: "template" },
      { _tag: "Reports", ws, report: "vat_summary", period: "2026-Q4" },
    ];
    for (const route of routes) {
      const crumbs = breadcrumbs(route);
      expect(Arr.filter(crumbs, (c) => Option.isNone(c.route)).length).toBe(1);
      expect(Option.flatMap(Arr.last(crumbs), (c) => c.route)).toEqual(Option.none());
    }
  });
});
