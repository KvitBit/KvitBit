import { beforeEach, describe, expect, mock, test } from "bun:test";
import { WorkspaceSlug } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type { Href } from "expo-router";
import { expoRouterStandIn } from "../testing/expo-router-stand-in";

const calls: Array<{ readonly method: "push" | "replace" | "navigate"; readonly href: Href }> = [];

mock.module("expo-router", () => ({
  ...expoRouterStandIn(),
  router: {
    back: () => undefined,
    canGoBack: () => false,
    push: (href: Href) => calls.push({ method: "push", href }),
    replace: (href: Href) => calls.push({ method: "replace", href }),
    navigate: (href: Href) => calls.push({ method: "navigate", href }),
  },
}));

const { isTabDestination, navigate, openWorkspaceAccount } = await import("./routes");

const ws = WorkspaceSlug.make("acme");

describe("mobile navigation routes", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  test("uses router.navigate for tab roots and flat tab sections (settings, reports)", () => {
    navigate({ _tag: "Settings", ws, section: "dangerZone" });
    navigate({ _tag: "Settings", ws, section: "taxRegime" });
    navigate({ _tag: "Reports", ws, report: "cashflow", period: "this_month" });
    navigate({ _tag: "Contacts", ws, query: {} });
    navigate({ _tag: "Documents", ws, query: {} });
    navigate({ _tag: "Dashboard", ws });

    expect(calls).toEqual([
      { method: "navigate", href: "/w/acme/settings/danger-zone" },
      { method: "navigate", href: "/w/acme/settings/tax-regime" },
      { method: "navigate", href: "/w/acme/reports/cashflow?period=this_month" },
      { method: "navigate", href: "/w/acme/contacts" },
      { method: "navigate", href: "/w/acme/documents" },
      { method: "navigate", href: "/w/acme" },
    ]);
  });

  test("uses router.push for drill-down detail and editor routes", () => {
    navigate({ _tag: "DocumentNew", ws, kind: "invoice" });
    navigate({ _tag: "ExpenseCapture", ws });
    navigate({ _tag: "Contact", ws, id: "new", mode: "edit" });

    expect(Arr.map(calls, (c) => c.method)).toEqual(["push", "push", "push"]);
  });

  test("uses router.replace when replace: true is passed, even for tab destinations", () => {
    navigate({ _tag: "Dashboard", ws }, { replace: true });
    navigate({ _tag: "More", ws }, { replace: true });

    expect(calls).toEqual([
      { method: "replace", href: "/w/acme" },
      { method: "replace", href: "/w/acme/more" },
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

  test("classifies tab destinations accurately", () => {
    expect(isTabDestination({ _tag: "Settings", ws, section: "taxRegime" })).toBe(true);
    expect(
      isTabDestination({ _tag: "Reports", ws, report: "vat_summary", period: "this_month" }),
    ).toBe(true);
    expect(isTabDestination({ _tag: "Contacts", ws, query: {} })).toBe(true);
    expect(isTabDestination({ _tag: "Contact", ws, id: "new", mode: "edit" })).toBe(false);
    expect(isTabDestination({ _tag: "DocumentNew", ws, kind: "invoice" })).toBe(false);
    expect(isTabDestination({ _tag: "ExpenseCapture", ws })).toBe(false);
  });
});
