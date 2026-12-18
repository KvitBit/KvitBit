import { beforeEach, describe, expect, mock, test } from "bun:test";
import { BankMovementId, WorkspaceSlug } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type { Href } from "expo-router";
import { expoRouterStandIn } from "../testing/expo-router-stand-in";

const calls: Array<{
  readonly method: "back" | "dismissAll" | "navigate" | "push" | "replace";
  readonly href?: Href;
}> = [];
let canGoBackValue = false;

mock.module("expo-router", () => ({
  ...expoRouterStandIn(),
  router: {
    back: () => calls.push({ method: "back" }),
    canGoBack: () => canGoBackValue,
    dismissAll: () => calls.push({ method: "dismissAll" }),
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

  test("uses router.navigate for stack-backed tab roots without dispatching dismissAll", () => {
    navigate({ _tag: "Contacts", ws, query: {} });
    navigate({ _tag: "Documents", ws, query: { status: "issued" } });
    navigate({ _tag: "BankMovements", ws, query: { status: "unmatched" } });

    expect(calls).toEqual([
      { method: "navigate", href: "/w/acme/contacts" },
      { method: "navigate", href: "/w/acme/documents?status=issued" },
      { method: "navigate", href: "/w/acme/bank-movements?status=unmatched" },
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
    const movementId = BankMovementId.make("01937c7a-0000-7000-8000-000000000901");
    navigate({ _tag: "DocumentNew", ws, kind: "invoice" });
    navigate({ _tag: "ExpenseCapture", ws });
    navigate({ _tag: "Contact", ws, id: "new", mode: "edit" });
    navigate({ _tag: "BankMovement", ws, id: movementId });

    expect(Arr.map(calls, (c) => c.method)).toEqual(["push", "push", "push", "push"]);
    expect(calls[3]?.href).toBe(`/w/acme/bank-movements/${movementId}`);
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
    openWorkspaceAccount({ ws });
    openWorkspaceAccount({ ws, tab: "profile" });

    expect(calls).toEqual([
      {
        method: "navigate",
        href: { pathname: "/w/[ws]/account", params: { ws } },
      },
      {
        method: "navigate",
        href: { pathname: "/w/[ws]/account/[tab]", params: { ws, tab: "profile" } },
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
    const movementId = BankMovementId.make("01937c7a-0000-7000-8000-000000000901");
    expect(isStackTabRoot({ _tag: "Contacts", ws, query: {} })).toBe(true);
    expect(isStackTabRoot({ _tag: "Documents", ws, query: {} })).toBe(true);
    expect(isStackTabRoot({ _tag: "BankMovements", ws, query: {} })).toBe(true);
    expect(isFlatTabDestination({ _tag: "Settings", ws, section: "taxRegime" })).toBe(true);
    expect(
      isFlatTabDestination({ _tag: "Reports", ws, report: "vat_summary", period: "this_month" }),
    ).toBe(true);
    expect(isStackTabRoot({ _tag: "Contact", ws, id: "new", mode: "edit" })).toBe(false);
    expect(isStackTabRoot({ _tag: "BankMovement", ws, id: movementId })).toBe(false);
    expect(isFlatTabDestination({ _tag: "DocumentNew", ws, kind: "invoice" })).toBe(false);
  });
});
