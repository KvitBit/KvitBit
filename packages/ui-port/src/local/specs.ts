/**
 * What the local store knows about each cached collection and each queueable write: the
 * contract schemas that encode a value into storage and decode it back out, structural conflict
 * handling metadata, and the aggregate an intent drains behind (ADR-0014 "Ordering"). Values
 * cross storage only as JSON.
 */

import {
  AccountPreferences,
  AccountPreferencesPatch,
  type Api,
  BrandingView,
  NotificationPreferences,
  NotificationPreferencesPatch,
  WebhookPatch,
  WebhookView,
  WorkspaceNotificationPreferences,
  WorkspaceNotificationPreferencesPatch,
} from "@kvitbit/api-contract";
import {
  type BankAccountId,
  BankMailFeedView,
  BankMovementSummary,
  BankMovementView,
  BrandingPatch,
  ContactInput,
  ContactView,
  CreateDraftInput,
  DocumentPatch,
  DocumentSummary,
  DocumentView,
  ExpenseInput,
  ExpensePatch,
  ExpenseSummary,
  ExpenseView,
  Page,
  PriceListItemInput,
  PriceListItemView,
  TemplateCreateInput,
  TemplateInput,
  TemplateView,
  UpdateBankMailFeedInput,
  type WebhookId,
  type WorkspaceId,
  WorkspaceSettingsPatch,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import type * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import type { CachedCollection, Intent, IntentKind, TargetRef } from "./schema";

/** The generated typed client's shape (a type only: this module never builds or calls one). */
export type ContractClient = HttpApiClient.ForApi<typeof Api>;

/** Encoded list responses and records, per collection. */
export const COLLECTION_SCHEMAS = {
  contacts: { list: Page(ContactView), record: ContactView },
  priceListItems: { list: Schema.Array(PriceListItemView), record: PriceListItemView },
  expenses: { list: Page(ExpenseSummary), record: ExpenseView },
  documents: { list: Page(DocumentSummary), record: DocumentView },
  bankMovements: { list: Page(BankMovementSummary), record: BankMovementView },
} as const;

interface ListEndpoints {
  readonly contacts: ContractClient["contacts"]["search"];
  readonly priceListItems: ContractClient["priceList"]["list"];
  readonly expenses: ContractClient["expenses"]["list"];
  readonly documents: ContractClient["documents"]["list"];
  readonly bankMovements: ContractClient["bankMovements"]["list"];
}

export type ListQuery<C extends CachedCollection> = NonNullable<
  Parameters<ListEndpoints[C]>[0]
>["query"];
export type ListValue<C extends CachedCollection> = (typeof COLLECTION_SCHEMAS)[C]["list"]["Type"];

/** Collections with a `get` endpoint (price list items have none, http-mcp-contracts 3.5.5). */
export const GETTABLE_COLLECTIONS = ["contacts", "expenses", "documents", "bankMovements"] as const;
export type GettableCollection = (typeof GETTABLE_COLLECTIONS)[number];
export type RecordValue<C extends GettableCollection> =
  (typeof COLLECTION_SCHEMAS)[C]["record"]["Type"];

/** A record reference that may still be a queued create's placeholder. */
export type RecordRef<Id extends string> = Id | { readonly pendingIntentId: string };

/**
 * How conflicts and retries are governed structurally for a write kind:
 * - `"review"`: explicit field-by-field user conflict review (`contacts.update`, `documents.editDraft`)
 * - `"stale"`: standard `If-Match` revisioned write (412 → `Stale` until user retry/discard)
 * - `"idempotent"`: creates (`Idempotency-Key` + client-minted UUIDv7) or revisionless idempotent writes
 */
type ConflictStrategy = "review" | "stale" | "idempotent";

/** Presentation class governing how an intent surfaces in sync UI (ADR-0018). */
type IntentSurface = "record" | "setting" | "ack";

export interface Spec<Input, Payload extends Schema.Top, Value extends Schema.Top> {
  readonly payload: Payload;
  readonly value: Value;
  /** The cached collection the confirmed reply lands in, if any. */
  readonly collection: CachedCollection | null;
  readonly scope: "Workspace" | "Account";
  readonly isCreate: boolean;
  readonly conflictStrategy: ConflictStrategy;
  readonly surface: IntentSurface;
  readonly payloadOf: (input: Input) => Payload["Type"];
  readonly target: (input: Input) => TargetRef | null;
  /** `null` for creates, whose aggregate is derived from their client-minted UUIDv7. */
  readonly aggregate: (input: Input) => string | null;
  readonly expectedRevision: (input: Input) => number | null;
  /** A caller's own Idempotency-Key (a retried MCP tool call); `null` mints one. */
  readonly requestKey: (input: Input) => string | null;
}

/** The shape every entry of `INTENT_SPECS` has, whatever its input type. */
interface SpecDefinition {
  readonly payload: Schema.Top;
  readonly value: Schema.Top;
  readonly collection: CachedCollection | null;
  readonly scope: "Workspace" | "Account";
  readonly isCreate: boolean;
  readonly conflictStrategy: ConflictStrategy;
  readonly surface: IntentSurface;
  readonly payloadOf: (input: never) => unknown;
  readonly target: (input: never) => TargetRef | null;
  readonly aggregate: (input: never) => string | null;
  readonly expectedRevision: (input: never) => number | null;
  readonly requestKey: (input: never) => string | null;
}

const targetOf = (ref: RecordRef<string>): TargetRef =>
  Predicate.isString(ref)
    ? { _tag: "Server", id: ref }
    : { _tag: "Pending", intentId: ref.pendingIntentId };

/** `document:<id>`, `contact:<id>`, `workspace`, `account` (ADR-0014 "Ordering"). */
export const aggregateKey = {
  template: (id: string) => `template:${id}`,
  document: (ref: TargetRef): string =>
    ref._tag === "Server" ? `document:${ref.id}` : `pending:${ref.intentId}`,
  item: (ref: TargetRef): string =>
    ref._tag === "Server" ? `item:${ref.id}` : `pending:${ref.intentId}`,
  expense: (ref: TargetRef): string =>
    ref._tag === "Server" ? `expense:${ref.id}` : `pending:${ref.intentId}`,
  contact: (ref: TargetRef): string =>
    ref._tag === "Server" ? `contact:${ref.id}` : `pending:${ref.intentId}`,
  bankMailFeed: (bankAccountId: string): string => `bankMailFeed:${bankAccountId}`,
  webhook: (webhookId: string): string => `webhook:${webhookId}`,
  workspaceNotificationPreferences: "workspaceNotificationPreferences",
  notificationPreferences: "notificationPreferences",
  pending: (intentId: string): string => `pending:${intentId}`,
  workspace: "workspace",
  account: "account",
} as const;

interface TemplateCreate {
  readonly workspaceId: WorkspaceId;
  readonly payload: TemplateCreateInput;
  readonly requestKey?: string;
}
interface TemplateChange {
  readonly workspaceId: WorkspaceId;
  readonly templateId: string;
  readonly expectedRevision: number;
}
interface TemplateUpdate extends TemplateChange {
  readonly payload: TemplateInput;
}
const templateChange = {
  value: TemplateView,
  collection: null,
  scope: "Workspace",
  isCreate: false,
  conflictStrategy: "stale",
  surface: "record",
  target: (input: TemplateChange) => targetOf(input.templateId),
  aggregate: (input: TemplateChange) => aggregateKey.template(input.templateId),
  expectedRevision: (input: TemplateChange) => input.expectedRevision,
  requestKey: () => null,
} as const;

interface PriceListItemCreate {
  readonly workspaceId: WorkspaceId;
  /** The caller's Idempotency-Key, so a retry with the same key cannot create twice. */
  readonly requestKey?: string;
  readonly payload: PriceListItemInput;
}
interface PriceListItemUpdate {
  readonly workspaceId: WorkspaceId;
  readonly itemId: RecordRef<string>;
  readonly expectedRevision: number | null;
  readonly payload: PriceListItemInput;
}
interface ExpenseCreate {
  readonly workspaceId: WorkspaceId;
  /** The caller's Idempotency-Key, so a retry with the same key cannot create twice. */
  readonly requestKey?: string;
  readonly payload: ExpenseInput;
}
interface ExpenseUpdate {
  readonly workspaceId: WorkspaceId;
  readonly expenseId: RecordRef<string>;
  readonly expectedRevision: number | null;
  readonly payload: ExpensePatch;
}
interface ContactsCreate {
  readonly workspaceId: WorkspaceId;
  /** The caller's Idempotency-Key, so a retry with the same key cannot create twice. */
  readonly requestKey?: string;
  readonly payload: ContactInput;
}
interface ContactsUpdate {
  readonly workspaceId: WorkspaceId;
  readonly contactId: RecordRef<string>;
  readonly expectedRevision: number | null;
  readonly payload: ContactInput;
}
interface DocumentsCreateDraft {
  readonly workspaceId: WorkspaceId;
  /** The caller's Idempotency-Key, so a retry with the same key cannot create twice. */
  readonly requestKey?: string;
  readonly payload: CreateDraftInput;
}
interface DocumentsEdit {
  readonly workspaceId: WorkspaceId;
  readonly documentId: RecordRef<string>;
  readonly expectedRevision: number | null;
  readonly payload: typeof DraftPatch.Type;
}
interface DocumentsDiscardDraft {
  readonly workspaceId: WorkspaceId;
  readonly documentId: RecordRef<string>;
  readonly expectedRevision: number | null;
}
interface WorkspaceUpdateSettings {
  readonly workspaceId: WorkspaceId;
  readonly expectedRevision: number;
  readonly payload: WorkspaceSettingsPatch;
}
interface BrandingUpdate {
  readonly workspaceId: WorkspaceId;
  readonly expectedRevision: number;
  readonly payload: BrandingPatch;
}
interface AccountUpdatePreferences {
  readonly expectedRevision: number;
  readonly payload: AccountPreferencesPatch;
}
interface NotificationUpdatePreferences {
  readonly payload: typeof NotificationPreferencesPatch.Type;
}
interface WorkspaceNotificationUpdatePreferences {
  readonly workspaceId: WorkspaceId;
  readonly payload: typeof WorkspaceNotificationPreferencesPatch.Type;
}
interface WorkspaceWebhookUpdate {
  readonly workspaceId: WorkspaceId;
  readonly webhookId: WebhookId;
  readonly payload: WebhookPatch;
}
interface BankMailFeedUpdate {
  readonly workspaceId: WorkspaceId;
  readonly bankAccountId: BankAccountId;
  readonly payload: UpdateBankMailFeedInput;
}

/**
 * A queued draft edit: no `number` (issued only, rule D4) and no `refreshParties` (rule D10).
 * Edits of issued documents stay online-only (ADR-0014 table).
 */
export const DraftPatch = DocumentPatch.mapFields(Struct.omit(["number", "refreshParties"]));

const Empty = Schema.Struct({});
const NoValue = Schema.Null;

/** Idempotent field-level writes that carry no optimistic revision (`expectedRevision === null`). */
const UNREVISIONED_PATCH_SPECS = {
  "notifications.markRead": {
    payload: Schema.String,
    value: NoValue,
    collection: null,
    scope: "Account",
    isCreate: false,
    conflictStrategy: "idempotent",
    surface: "ack",
    payloadOf: (input: { readonly id: string }) => input.id,
    target: () => null,
    aggregate: (input: { readonly id: string }) => `notification:${input.id}`,
    expectedRevision: () => null,
    requestKey: () => null,
  },
  "notifications.updatePreferences": {
    payload: NotificationPreferencesPatch,
    value: NotificationPreferences,
    collection: null,
    scope: "Account",
    isCreate: false,
    conflictStrategy: "idempotent",
    surface: "setting",
    payloadOf: (input: NotificationUpdatePreferences) => input.payload,
    target: () => null,
    aggregate: () => aggregateKey.notificationPreferences,
    expectedRevision: () => null,
    requestKey: () => null,
  } satisfies Spec<
    NotificationUpdatePreferences,
    typeof NotificationPreferencesPatch,
    typeof NotificationPreferences
  >,
  "workspaceNotifications.updatePreferences": {
    payload: WorkspaceNotificationPreferencesPatch,
    value: WorkspaceNotificationPreferences,
    collection: null,
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "idempotent",
    surface: "setting",
    payloadOf: (input: WorkspaceNotificationUpdatePreferences) => input.payload,
    target: () => null,
    aggregate: () => aggregateKey.workspaceNotificationPreferences,
    expectedRevision: () => null,
    requestKey: () => null,
  } satisfies Spec<
    WorkspaceNotificationUpdatePreferences,
    typeof WorkspaceNotificationPreferencesPatch,
    typeof WorkspaceNotificationPreferences
  >,
  "workspaceWebhooks.updateWebhook": {
    payload: WebhookPatch,
    value: WebhookView,
    collection: null,
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "idempotent",
    surface: "setting",
    payloadOf: (input: WorkspaceWebhookUpdate) => input.payload,
    target: (input: WorkspaceWebhookUpdate) => targetOf(input.webhookId),
    aggregate: (input: WorkspaceWebhookUpdate) => aggregateKey.webhook(input.webhookId),
    expectedRevision: () => null,
    requestKey: () => null,
  } satisfies Spec<WorkspaceWebhookUpdate, typeof WebhookPatch, typeof WebhookView>,
  "bankMovements.updateFeed": {
    payload: UpdateBankMailFeedInput,
    value: BankMailFeedView,
    collection: null,
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "idempotent",
    surface: "setting",
    payloadOf: (input: BankMailFeedUpdate) => input.payload,
    target: (input: BankMailFeedUpdate) => targetOf(input.bankAccountId),
    aggregate: (input: BankMailFeedUpdate) => aggregateKey.bankMailFeed(input.bankAccountId),
    expectedRevision: () => null,
    requestKey: () => null,
  } satisfies Spec<BankMailFeedUpdate, typeof UpdateBankMailFeedInput, typeof BankMailFeedView>,
} as const;

export const INTENT_SPECS = {
  "templates.create": {
    payload: TemplateCreateInput,
    value: TemplateView,
    collection: null,
    scope: "Workspace",
    isCreate: true,
    conflictStrategy: "idempotent",
    surface: "record",
    payloadOf: (input: TemplateCreate) => input.payload,
    target: () => null,
    aggregate: () => null,
    expectedRevision: () => null,
    requestKey: (input) => input.requestKey ?? null,
  } satisfies Spec<TemplateCreate, typeof TemplateCreateInput, typeof TemplateView>,
  "templates.update": {
    ...templateChange,
    payload: TemplateInput,
    payloadOf: (input: TemplateUpdate) => input.payload,
  },
  "templates.removeSchedule": {
    ...templateChange,
    payload: Empty,
    payloadOf: (_input: TemplateChange) => ({}),
  },
  ...UNREVISIONED_PATCH_SPECS,
  "priceList.create": {
    payload: PriceListItemInput,
    value: PriceListItemView,
    collection: "priceListItems",
    scope: "Workspace",
    isCreate: true,
    conflictStrategy: "idempotent",
    surface: "record",
    payloadOf: (input: PriceListItemCreate) => input.payload,
    target: () => null,
    aggregate: () => null,
    expectedRevision: () => null,
    requestKey: (input) => input.requestKey ?? null,
  } satisfies Spec<PriceListItemCreate, typeof PriceListItemInput, typeof PriceListItemView>,
  "priceList.update": {
    payload: PriceListItemInput,
    value: PriceListItemView,
    collection: "priceListItems",
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "stale",
    surface: "record",
    payloadOf: (input: PriceListItemUpdate) => input.payload,
    target: (input: PriceListItemUpdate) => targetOf(input.itemId),
    aggregate: (input: PriceListItemUpdate) => aggregateKey.item(targetOf(input.itemId)),
    expectedRevision: (input: PriceListItemUpdate) => input.expectedRevision,
    requestKey: () => null,
  } satisfies Spec<PriceListItemUpdate, typeof PriceListItemInput, typeof PriceListItemView>,
  "expenses.record": {
    payload: ExpenseInput,
    value: ExpenseView,
    collection: "expenses",
    scope: "Workspace",
    isCreate: true,
    conflictStrategy: "idempotent",
    surface: "record",
    payloadOf: (input: ExpenseCreate) => input.payload,
    target: () => null,
    aggregate: () => null,
    expectedRevision: () => null,
    requestKey: (input) => input.requestKey ?? null,
  } satisfies Spec<ExpenseCreate, typeof ExpenseInput, typeof ExpenseView>,
  "expenses.edit": {
    payload: ExpensePatch,
    value: ExpenseView,
    collection: "expenses",
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "stale",
    surface: "record",
    payloadOf: (input: ExpenseUpdate) => input.payload,
    target: (input: ExpenseUpdate) => targetOf(input.expenseId),
    aggregate: (input: ExpenseUpdate) => aggregateKey.expense(targetOf(input.expenseId)),
    expectedRevision: (input: ExpenseUpdate) => input.expectedRevision,
    requestKey: () => null,
  } satisfies Spec<ExpenseUpdate, typeof ExpensePatch, typeof ExpenseView>,
  "contacts.create": {
    payload: ContactInput,
    value: ContactView,
    collection: "contacts",
    scope: "Workspace",
    isCreate: true,
    conflictStrategy: "idempotent",
    surface: "record",
    payloadOf: (input: ContactsCreate) => input.payload,
    target: () => null,
    aggregate: () => null,
    expectedRevision: () => null,
    requestKey: (input) => input.requestKey ?? null,
  } satisfies Spec<ContactsCreate, typeof ContactInput, typeof ContactView>,
  "contacts.update": {
    payload: ContactInput,
    value: ContactView,
    collection: "contacts",
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "review",
    surface: "record",
    payloadOf: (input: ContactsUpdate) => input.payload,
    target: (input: ContactsUpdate) => targetOf(input.contactId),
    aggregate: (input: ContactsUpdate) => aggregateKey.contact(targetOf(input.contactId)),
    expectedRevision: (input: ContactsUpdate) => input.expectedRevision,
    requestKey: () => null,
  } satisfies Spec<ContactsUpdate, typeof ContactInput, typeof ContactView>,
  "documents.createDraft": {
    payload: CreateDraftInput,
    value: DocumentView,
    collection: "documents",
    scope: "Workspace",
    isCreate: true,
    conflictStrategy: "idempotent",
    surface: "record",
    payloadOf: (input: DocumentsCreateDraft) => input.payload,
    target: () => null,
    aggregate: () => null,
    expectedRevision: () => null,
    requestKey: (input) => input.requestKey ?? null,
  } satisfies Spec<DocumentsCreateDraft, typeof CreateDraftInput, typeof DocumentView>,
  "documents.editDraft": {
    payload: DraftPatch,
    value: DocumentView,
    collection: "documents",
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "review",
    surface: "record",
    payloadOf: (input: DocumentsEdit) => input.payload,
    target: (input: DocumentsEdit) => targetOf(input.documentId),
    aggregate: (input: DocumentsEdit) => aggregateKey.document(targetOf(input.documentId)),
    expectedRevision: (input: DocumentsEdit) => input.expectedRevision,
    requestKey: () => null,
  } satisfies Spec<DocumentsEdit, typeof DraftPatch, typeof DocumentView>,
  "documents.discardDraft": {
    payload: Empty,
    value: NoValue,
    collection: "documents",
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "stale",
    surface: "record",
    payloadOf: (_input: DocumentsDiscardDraft) => ({}),
    target: (input: DocumentsDiscardDraft) => targetOf(input.documentId),
    aggregate: (input: DocumentsDiscardDraft) => aggregateKey.document(targetOf(input.documentId)),
    expectedRevision: (input: DocumentsDiscardDraft) => input.expectedRevision,
    requestKey: () => null,
  } satisfies Spec<DocumentsDiscardDraft, typeof Empty, typeof NoValue>,
  "workspace.updateSettings": {
    payload: WorkspaceSettingsPatch,
    value: WorkspaceView,
    collection: null,
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "stale",
    surface: "setting",
    payloadOf: (input: WorkspaceUpdateSettings) => input.payload,
    target: () => null,
    aggregate: () => aggregateKey.workspace,
    expectedRevision: (input: WorkspaceUpdateSettings) => input.expectedRevision,
    requestKey: () => null,
  } satisfies Spec<WorkspaceUpdateSettings, typeof WorkspaceSettingsPatch, typeof WorkspaceView>,
  "branding.updateBranding": {
    payload: BrandingPatch,
    value: BrandingView,
    collection: null,
    scope: "Workspace",
    isCreate: false,
    conflictStrategy: "stale",
    surface: "setting",
    payloadOf: (input: BrandingUpdate) => input.payload,
    target: () => null,
    aggregate: () => aggregateKey.workspace,
    expectedRevision: (input: BrandingUpdate) => input.expectedRevision,
    requestKey: () => null,
  } satisfies Spec<BrandingUpdate, typeof BrandingPatch, typeof BrandingView>,
  "account.updatePreferences": {
    payload: AccountPreferencesPatch,
    value: AccountPreferences,
    collection: null,
    scope: "Account",
    isCreate: false,
    conflictStrategy: "stale",
    surface: "setting",
    payloadOf: (input: AccountUpdatePreferences) => input.payload,
    target: () => null,
    aggregate: () => aggregateKey.account,
    expectedRevision: (input: AccountUpdatePreferences) => input.expectedRevision,
    requestKey: () => null,
  } satisfies Spec<
    AccountUpdatePreferences,
    typeof AccountPreferencesPatch,
    typeof AccountPreferences
  >,
} as const satisfies Record<IntentKind, SpecDefinition>;

/** Kinds whose structural `conflictStrategy` requires explicit field-by-field review. */
export type ReviewKind = {
  [K in IntentKind]: (typeof INTENT_SPECS)[K]["conflictStrategy"] extends "review" ? K : never;
}[IntentKind];

/** Narrows an intent kind using its structural `conflictStrategy: "review"` declaration. */
export const hasReviewConflict = (kind: IntentKind): kind is ReviewKind =>
  INTENT_SPECS[kind].conflictStrategy === "review";

/** The permanent aggregate key for a record-creating intent given its canonical record id. */
export const serverAggregate = ({
  kind,
  id,
}: {
  readonly kind: IntentKind;
  readonly id: string;
}): string => {
  if (kind === "templates.create") return aggregateKey.template(id);
  const ref = { _tag: "Server", id } as const;
  switch (INTENT_SPECS[kind].collection) {
    case "contacts":
      return aggregateKey.contact(ref);
    case "expenses":
      return aggregateKey.expense(ref);
    case "priceListItems":
      return aggregateKey.item(ref);
    default:
      return aggregateKey.document(ref);
  }
};

const RECORD_AGGREGATE_PREFIX = /^(?:contact|document|item|expense|template):(.+)$/;

/** Permanent record id of a create or record-targeted intent, or null for non-record intents. */
export const recordIdOf = (intent: Intent): string | null => {
  if (intent.target?._tag === "Server") return intent.target.id;
  const match = RECORD_AGGREGATE_PREFIX.exec(intent.aggregate);
  return match?.[1] ?? null;
};

type Specs = typeof INTENT_SPECS;
/** The page's input for one queueable write. */
export type WriteInput<K extends IntentKind> = Parameters<Specs[K]["payloadOf"]>[0];
/** The confirmed server value of one queueable write. */
export type WriteValue<K extends IntentKind> = Specs[K]["value"]["Type"];
