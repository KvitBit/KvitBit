/**
 * Breadcrumbs for Workspace routes: Workspace › Section › page. Derived from the Route alone, so
 * every adapter shows the same trail without loading data. Entity detail routes (a document, a
 * contact) end at their section: the page heading names the entity.
 */

import * as Match from "effect/Match";
import * as Option from "effect/Option";
import type { MessageKey } from "../i18n";
import { type Text, text } from "../text";
import { type NavSection, navLabelKey, type Route, type WorkspaceRoute } from "./routes";

export interface Crumb {
  /** None: the Workspace name, which the adapter knows from its session. */
  readonly label: Option.Option<Text<MessageKey>>;
  /** None: the current page (rendered with aria-current, not as a link). */
  readonly route: Option.Option<WorkspaceRoute>;
}

const link = (key: MessageKey, route: WorkspaceRoute): Crumb => ({
  label: Option.some(text(key)),
  route: Option.some(route),
});

const here = (key: MessageKey): Crumb => ({ label: Option.some(text(key)), route: Option.none() });

const section = (key: NavSection, route: WorkspaceRoute): Crumb => link(navLabelKey(key), route);

const tail = (route: WorkspaceRoute): ReadonlyArray<Crumb> =>
  Match.valueTags(route, {
    Dashboard: () => [],
    Documents: () => [here(navLabelKey("documents"))],
    DocumentNew: (r) => [
      section("documents", { _tag: "Documents", ws: r.ws, query: {} }),
      here(
        r.kind === "proforma"
          ? "documents.editor.titleNewProforma"
          : "documents.editor.titleNewInvoice",
      ),
    ],
    Document: (r) => [section("documents", { _tag: "Documents", ws: r.ws, query: {} })],
    DocumentEdit: (r) => [
      section("documents", { _tag: "Documents", ws: r.ws, query: {} }),
      here("common.action.edit"),
    ],
    Templates: () => [here(navLabelKey("templates"))],
    TemplateNew: (r) => [
      section("templates", { _tag: "Templates", ws: r.ws }),
      here("templates.list.new"),
    ],
    Template: (r) => [section("templates", { _tag: "Templates", ws: r.ws })],
    Expenses: () => [here(navLabelKey("expenses"))],
    ExpenseCapture: (r) => [
      section("expenses", { _tag: "Expenses", ws: r.ws, query: {} }),
      here("expenses.capture.title"),
    ],
    ExpenseNew: (r) => [
      section("expenses", { _tag: "Expenses", ws: r.ws, query: {} }),
      here("expenses.list.new"),
    ],
    Expense: (r) => [section("expenses", { _tag: "Expenses", ws: r.ws, query: {} })],
    BankMovements: () => [here(navLabelKey("bankMovements"))],
    BankMovement: (r) => [section("bankMovements", { _tag: "BankMovements", ws: r.ws, query: {} })],
    Contacts: () => [here(navLabelKey("contacts"))],
    ContactNew: (r) => [
      section("contacts", { _tag: "Contacts", ws: r.ws, query: {} }),
      here("contacts.list.new"),
    ],
    Contact: (r) => [section("contacts", { _tag: "Contacts", ws: r.ws, query: {} })],
    PriceList: () => [here(navLabelKey("priceList"))],
    Reports: (r) => [
      section("reports", { ...r, report: "revenue" }),
      here(`enum.reportKind.${r.report}`),
    ],
    Settings: (r) => [
      section("settings", { _tag: "Settings", ws: r.ws, section: "issuingEntity" }),
      here(`settings.nav.${r.section}`),
    ],
    More: () => [here(navLabelKey("more"))],
  });

/** The trail for a Workspace route, Workspace first; empty outside the Workspace scope. */
export const breadcrumbs = (r: Route): ReadonlyArray<Crumb> => {
  if (!("ws" in r)) return [];
  const rest = tail(r);
  const workspace: Crumb = {
    label: Option.none(),
    route: rest.length === 0 ? Option.none() : Option.some({ _tag: "Dashboard", ws: r.ws }),
  };
  return [workspace, ...rest];
};
