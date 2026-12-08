import { beforeEach, describe, expect, mock, test } from "bun:test";
import { WorkspaceSlug } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type { Href } from "expo-router";
import { expoRouterStandIn } from "../testing/expo-router-stand-in";

const calls: Array<{
  readonly method: "back" | "dismissTo" | "navigate" | "push" | "replace";
  readonly href?: Href;
}> = [];
let canGoBackValue = false;

mock.module("expo-router", () => ({
  ...expoRouterStandIn(),
  router: {
    back: () => calls.push({ method: "back" }),
    canGoBack: () => canGoBackValue,
    dismissTo: (href: Href) => calls.push({ method: "dismissTo", href }),
    navigate: (href: Href) => calls.push({ method: "navigate", href }),
    push: (href: Href) => calls.push({ method: "push", href }),
    replace: (href: Href) => calls.push({ method: "replace", href }),
  },
}));

const { backOrReplace, isFlatTabDestination, isStackTabRoot, navigate, openWorkspaceAccount } =
  await import("./routes");

const ws = WorkspaceSlug.make("acme");

describe("mobile navigation routes", () => {
  beforeEach(() => {
    calls.length = 0;
    canGoBackValue = false;
  });

  test("uses router.dismissTo for stack-backed tab roots (contacts, templates, documents, expenses)", () => {
    navigate({ _tag: "Contacts", ws, query: {} });
    navigate({ _tag: "Templates", ws });
    navigate({ _tag: "Documents", ws, query: {} });
    navigate({ _tag: "Expenses", ws, query: {} });

    expect(calls).toEqual([
      { method: "dismissTo", href: "/w/acme/contacts" },
      { method: "dismissTo", href: "/w/acme/templates" },
      { method: "dismissTo", href: "/w/acme/documents" },
      { method: "dismissTo", href: "/w/acme/expenses" },
    ]);
  });

  test("uses router.navigate for flat tab destinations (settings, reports, dashboard, more, price list)", () => {
    navigate({ _tag: "Settings", ws, section: "dangerZone" });
    navigate({ _tag: "Settings", ws, section: "taxRegime" });
    navigate({ _tag: "Reports", ws, report: "cashflow", period: "this_month" });
    navigate({ _tag: "Dashboard", ws });
    navigate({ _tag: "More", ws });

    expect(calls).toEqual([
      { method: "navigate", href: "/w/acme/settings/danger-zone" },
      { method: "navigate", href: "/w/acme/settings/tax-regime" },
      { method: "navigate", href: "/w/acme/reports/cashflow?period=this_month" },
      { method: "navigate", href: "/w/acme" },
      { method: "navigate", href: "/w/acme/more" },
    ]);
  });

  test("uses router.push for drill-down detail and editor routes", () => {
    navigate({ _tag: "DocumentNew", ws, kind: "invoice" });
    navigate({ _tag: "ExpenseCapture", ws });
    navigate({ _tag: "Contact", ws, id: "new", mode: "edit" });

    expect(Arr.map(calls, (c) => c.method)).toEqual(["push", "push", "push"]);
  });

  test("uses router.replace when replace: true is passed", () => {
    navigate({ _tag: "Dashboard", ws }, { replace: true });
    navigate({ _tag: "Contacts", ws, query: {} }, { replace: true });

    expect(calls).toEqual([
      { method: "replace", href: "/w/acme" },
      { method: "replace", href: "/w/acme/contacts" },
    ]);
  });

  test("uses router.navigate for openWorkspaceAccount", () => {
    openWorkspaceAccount({ ws, tab: "profile" });

    expect(calls).toEqual([
      {
        method: "navigate",
        href: { pathname: "/w/[ws]/account", params: { ws, tab: "profile" } },
      },
    ]);
  });

  test("backOrReplace calls router.back when history exists and replaces with fallback otherwise", () => {
    canGoBackValue = true;
    backOrReplace({ _tag: "Contacts", ws, query: {} });
    canGoBackValue = false;
    backOrReplace({ _tag: "Contacts", ws, query: {} });

    expect(calls).toEqual([{ method: "back" }, { method: "replace", href: "/w/acme/contacts" }]);
  });

  test("classifies stack tab roots and flat tab destinations accurately", () => {
    expect(isStackTabRoot({ _tag: "Contacts", ws, query: {} })).toBe(true);
    expect(isStackTabRoot({ _tag: "Documents", ws, query: {} })).toBe(true);
    expect(isFlatTabDestination({ _tag: "Settings", ws, section: "taxRegime" })).toBe(true);
    expect(
      isFlatTabDestination({ _tag: "Reports", ws, report: "vat_summary", period: "this_month" }),
    ).toBe(true);
    expect(isStackTabRoot({ _tag: "Contact", ws, id: "new", mode: "edit" })).toBe(false);
    expect(isFlatTabDestination({ _tag: "DocumentNew", ws, kind: "invoice" })).toBe(false);
  });
});
