/** Runners for contacts, expenses, price list items and templates. */

import { Api } from "@kvitbit/ui-port";
import type { CommandId, Subject } from "@kvitbit/ui-port/commands";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";

import { href } from "../../routing";
import { done, type Runner, type RunRequest, type RunWorkspace } from "./contract";
import { type ToastKey, toast } from "./copy";
import { idempotent, knownRevision, requireSubject, requireWorkspace, runner } from "./support";

const subjectIn = <K extends "contact" | "expense" | "priceListItem" | "template">(kind: K) =>
  Effect.fn("palette.record.subject")(function* (request: RunRequest) {
    const ws = yield* requireWorkspace(request);
    const subject = yield* requireSubject(kind)(request);
    return { ws, subject };
  });

const contactAt = subjectIn("contact");
const templateAt = subjectIn("template");

const contactArchive = runner(
  Effect.fn("palette.contact.archive")(function* (request: RunRequest) {
    const { ws, subject } = yield* contactAt(request);
    const store = yield* LocalStore;
    yield* store.online((c) =>
      c.contacts.archive({ params: { workspaceId: ws.id, contactId: subject.id } }),
    );
    return done({ toast: toast(request.locale, "contactArchived"), refresh: true });
  }),
);

const refreshed = {
  updated: "contactUpdated",
  not_modified: "contactCurrent",
  missing: "contactMissing",
} as const satisfies Record<"updated" | "not_modified" | "missing", ToastKey>;

const contactRefresh = runner(
  Effect.fn("palette.contact.refresh")(function* (request: RunRequest) {
    const { ws, subject } = yield* contactAt(request);
    const store = yield* LocalStore;
    const result = yield* store.online((c) =>
      c.addressBooks.refresh({ params: { workspaceId: ws.id, contactId: subject.id } }),
    );
    return done({ toast: toast(request.locale, refreshed[result.outcome]), refresh: true });
  }),
);

/** If-Match comes from what the user saw; the cached or fetched expense only when that is unknown. */
const expenseRevision = Effect.fn("palette.expense.revision")(function* (
  ws: RunWorkspace,
  expense: Extract<Subject, { readonly kind: "expense" }>,
) {
  const known = knownRevision(expense);
  if (known !== null) return known;
  const store = yield* LocalStore;
  const got = yield* store.get({
    collection: "expenses",
    workspaceId: ws.id,
    id: expense.id,
    policy: "networkFirst",
  });
  return got.value.revision;
});

/** Revision-guarded (rule C2). */
const expenseRemove = runner(
  Effect.fn("palette.expense.remove")(function* (request: RunRequest) {
    const { ws, subject } = yield* subjectIn("expense")(request);
    const store = yield* LocalStore;
    const revision = yield* expenseRevision(ws, subject);
    yield* store.online((c) =>
      c.expenses.remove({
        params: { workspaceId: ws.id, expenseId: subject.id },
        headers: Api.ifMatchHeaders(revision),
      }),
    );
    return done({
      toast: toast(request.locale, "expenseRemoved"),
      navigate: href({ _tag: "Expenses", ws: ws.slug, query: {} }),
      refresh: true,
    });
  }),
);

const priceListItemArchive = runner(
  Effect.fn("palette.priceListItem.archive")(function* (request: RunRequest) {
    const { ws, subject } = yield* subjectIn("priceListItem")(request);
    const store = yield* LocalStore;
    yield* store.online((c) =>
      c.priceList.archive({ params: { workspaceId: ws.id, itemId: subject.id } }),
    );
    return done({ toast: toast(request.locale, "itemArchived"), refresh: true });
  }),
);

const templateResume = runner(
  Effect.fn("palette.template.resume")(function* (request: RunRequest) {
    const { ws, subject } = yield* templateAt(request);
    const store = yield* LocalStore;
    yield* store.online((c) =>
      c.templates.resume({ params: { workspaceId: ws.id, templateId: subject.id } }),
    );
    return done({ toast: toast(request.locale, "scheduleResumed"), refresh: true });
  }),
);

/** Creates a draft from the template and opens it in the editor, as the template page does. */
const templateUse = runner(
  Effect.fn("palette.template.use")(function* (request: RunRequest) {
    const { ws, subject } = yield* templateAt(request);
    const store = yield* LocalStore;
    const created = yield* store.online((c) =>
      c.templates.use({
        params: { workspaceId: ws.id, templateId: subject.id },
        headers: idempotent(request),
        payload: { as: "draft" },
      }),
    );
    return done({
      toast: toast(request.locale, "draftCreated"),
      navigate: href({ _tag: "DocumentEdit", ws: ws.slug, id: created.id }),
    });
  }),
);

const templateArchive = runner(
  Effect.fn("palette.template.archive")(function* (request: RunRequest) {
    const { ws, subject } = yield* templateAt(request);
    const store = yield* LocalStore;
    yield* store.online((c) =>
      c.templates.archive({ params: { workspaceId: ws.id, templateId: subject.id } }),
    );
    return done({
      toast: toast(request.locale, "templateArchived"),
      navigate: href({ _tag: "Templates", ws: ws.slug }),
      refresh: true,
    });
  }),
);

export const RECORD_RUNNERS = {
  "contact.archive": contactArchive,
  "contact.refresh": contactRefresh,
  "expense.remove": expenseRemove,
  "priceListItem.archive": priceListItemArchive,
  "template.resume": templateResume,
  "template.use": templateUse,
  "template.archive": templateArchive,
} satisfies Partial<Record<CommandId, Runner>>;
