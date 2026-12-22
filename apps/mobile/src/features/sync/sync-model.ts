/**
 * Pure presentation for the dedicated Sync surfaces (ADR-0018 L3): the shell badge, the human
 * label of each intent and where Review leads.
 */
import {
  ContactId,
  DocumentId,
  ExpenseId,
  TemplateId,
  WorkspaceId,
  type WorkspaceSlug,
} from "@kvitbit/domain/contract";
import {
  hasReviewConflict,
  type Intent,
  type IntentKind,
  type IntentPhase,
  intentPhase,
  recordIdOf,
  type SyncStatus,
} from "@kvitbit/ui-port/local";
import type { Route } from "@kvitbit/ui-port/view-models";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export interface SyncBadge {
  readonly count: number;
  /** `attention` intents wait for the user: the badge takes the error tone. */
  readonly blocked: boolean;
}

/** `attention` in error tone, else `deferred`; nothing (and no layout change) when both are 0. */
export const syncBadge = (status: SyncStatus | null): SyncBadge | undefined => {
  if (status === null) return undefined;
  if (status.attention > 0) return { count: status.attention, blocked: true };
  return status.deferred > 0 ? { count: status.deferred, blocked: false } : undefined;
};

type LabelKey =
  | "account.appearance.title"
  | "account.notifications.title"
  | "workspace.notifications.title"
  | "workspace.webhooks.title"
  | "settings.bankMailFeed.title"
  | "settings.title"
  | "settings.branding.title"
  | "contacts.editor.title"
  | "documents.editor.titleDraft"
  | "shell.nav.priceList"
  | "shell.nav.expenses"
  | "shell.nav.templates"
  | "templates.schedule.detach"
  | "notifications.title";

const LABELS: Readonly<Record<IntentKind, LabelKey>> = {
  "priceList.create": "shell.nav.priceList",
  "priceList.update": "shell.nav.priceList",
  "expenses.record": "shell.nav.expenses",
  "expenses.edit": "shell.nav.expenses",
  "templates.create": "shell.nav.templates",
  "templates.update": "shell.nav.templates",
  "templates.removeSchedule": "templates.schedule.detach",
  "notifications.markRead": "notifications.title",
  "notifications.updatePreferences": "account.notifications.title",
  "workspaceNotifications.updatePreferences": "workspace.notifications.title",
  "workspaceWebhooks.updateWebhook": "workspace.webhooks.title",
  "bankMovements.updateFeed": "settings.bankMailFeed.title",
  "contacts.create": "contacts.editor.title",
  "contacts.update": "contacts.editor.title",
  "documents.createDraft": "documents.editor.titleDraft",
  "documents.editDraft": "documents.editor.titleDraft",
  "documents.discardDraft": "documents.editor.titleDraft",
  "workspace.updateSettings": "settings.title",
  "branding.updateBranding": "settings.branding.title",
  "account.updatePreferences": "account.appearance.title",
};

export const syncLabelKey = (intent: Intent): LabelKey => LABELS[intent.kind];

const named = Schema.decodeUnknownOption(
  Schema.Struct({ name: Schema.String.pipe(Schema.check(Schema.isNonEmpty())) }),
);
const described = Schema.decodeUnknownOption(
  Schema.Struct({ description: Schema.String.pipe(Schema.check(Schema.isNonEmpty())) }),
);

/** The record name the user typed, when the payload carries one. */
export const syncDetail = (intent: Intent): string | null =>
  named(intent.payload).pipe(
    Option.map((value) => value.name),
    Option.orElse(() => described(intent.payload).pipe(Option.map((value) => value.description))),
    Option.getOrNull,
  );

/** Whether Review must open the field-by-field conflict editor rather than the record. */
export const needsEditReview = (intent: Intent): boolean =>
  intent.state._tag === "Stale" &&
  intent.target?._tag === "Server" &&
  hasReviewConflict(intent.kind);

export interface EditReviewTarget {
  readonly kind: "contacts.update" | "documents.editDraft";
  readonly workspaceId: WorkspaceId;
  readonly target: string;
}

/** Where a contact or draft edit's field-by-field review reads its conflict, if it has one. */
export const editReviewTarget = (intent: Intent): Option.Option<EditReviewTarget> => {
  const kind = intent.kind;
  if (kind !== "contacts.update" && kind !== "documents.editDraft") return Option.none();
  if (intent.target?._tag !== "Server" || intent.scope._tag !== "Workspace") return Option.none();
  return Option.some({
    kind,
    workspaceId: WorkspaceId.make(intent.scope.workspaceId),
    target: intent.target.id,
  });
};

/** The status line for one row; `Unconfirmed` keeps its reconciliation warning. */
export type SyncRowStatus = "sending" | "deferred" | "stale" | "failed" | "unconfirmed" | "signIn";

export const syncRowStatus = ({
  intent,
  awaited,
}: {
  readonly intent: Intent;
  readonly awaited: ReadonlySet<string>;
}): SyncRowStatus => {
  const phase: IntentPhase = intentPhase(intent, awaited);
  if (phase !== "attention") return phase;
  switch (intent.state._tag) {
    case "Stale":
      return "stale";
    case "Unconfirmed":
      return "unconfirmed";
    case "NeedsSignIn":
      return "signIn";
    default:
      return "failed";
  }
};

const recordId = (intent: Intent) => Option.fromNullOr(recordIdOf(intent));
const contactId = (intent: Intent) =>
  recordId(intent).pipe(Option.flatMap(Schema.decodeOption(ContactId)));
const documentId = (intent: Intent) =>
  recordId(intent).pipe(Option.flatMap(Schema.decodeOption(DocumentId)));
const expenseId = (intent: Intent) =>
  recordId(intent).pipe(Option.flatMap(Schema.decodeOption(ExpenseId)));
const templateId = (intent: Intent) =>
  recordId(intent).pipe(Option.flatMap(Schema.decodeOption(TemplateId)));

/** Where Review leads for a workspace record; settings and account kinds use `REVIEW_PATHS`. */
export const reviewRoute = ({
  intent,
  ws,
}: {
  readonly intent: Intent;
  readonly ws: WorkspaceSlug;
}): Route | null => {
  switch (intent.kind) {
    case "contacts.create":
    case "contacts.update":
      return contactId(intent).pipe(
        Option.map((id) => ({ _tag: "Contact", ws, id, mode: "edit" }) as const),
        Option.getOrNull,
      );
    case "documents.createDraft":
    case "documents.editDraft":
    case "documents.discardDraft":
      return documentId(intent).pipe(
        Option.map((id) => ({ _tag: "DocumentEdit", ws, id }) as const),
        Option.getOrNull,
      );
    case "expenses.record":
    case "expenses.edit":
      return expenseId(intent).pipe(
        Option.map((id) => ({ _tag: "Expense", ws, id, mode: "edit" }) as const),
        Option.getOrNull,
      );
    default:
      return reviewCollectionRoute(intent, ws);
  }
};

const reviewCollectionRoute = (intent: Intent, ws: WorkspaceSlug): Route | null => {
  switch (intent.kind) {
    case "priceList.create":
    case "priceList.update":
      return { _tag: "PriceList", ws };
    case "templates.create":
    case "templates.update":
    case "templates.removeSchedule":
      return templateId(intent).pipe(
        Option.map(
          (id): Route => ({
            _tag: "Template",
            ws,
            id,
            tab: intent.kind === "templates.removeSchedule" ? "schedule" : "template",
          }),
        ),
        Option.getOrElse((): Route => ({ _tag: "Templates", ws })),
      );
    case "branding.updateBranding":
      return { _tag: "Settings", ws, section: "branding" };
    case "bankMovements.updateFeed":
      return { _tag: "Settings", ws, section: "bankAccounts" };
    case "workspaceNotifications.updatePreferences":
      return { _tag: "Settings", ws, section: "notifications" };
    default:
      return null;
  }
};

/** Screens outside the workspace `Route` set that Review opens directly. */
export type ReviewPath =
  | "settings"
  | "webhooks"
  | "accountAppearance"
  | "accountNotifications"
  | "inbox";

export const reviewPath = (intent: Intent): ReviewPath | null => {
  switch (intent.kind) {
    case "workspace.updateSettings":
      return "settings";
    case "workspaceWebhooks.updateWebhook":
      return "webhooks";
    case "account.updatePreferences":
      return "accountAppearance";
    case "notifications.updatePreferences":
      return "accountNotifications";
    case "notifications.markRead":
      return "inbox";
    default:
      return null;
  }
};
