/**
 * Typed views of the specs: one entry per collection and per write kind, so a generic
 * `list<C>` or `write<K>` indexes a mapped table and keeps its value type without assertions.
 * Values cross storage as `Schema.toCodecJson` encodings.
 */

import type { WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { ConfirmedView } from "../policy";
import type { CachedCollection, IntentKind, StorageScope, TargetRef } from "../schema";
import {
  COLLECTION_SCHEMAS,
  type GettableCollection,
  INTENT_SPECS,
  type ListValue,
  type RecordValue,
  type Spec,
  type WriteInput,
  type WriteValue,
} from "../specs";

type Codable = Schema.Top & {
  readonly DecodingServices: never;
  readonly EncodingServices: never;
};

const toJson = Schema.decodeUnknownEffect(Schema.Json);

const decoderOf = <S extends Codable>(schema: S) =>
  Schema.decodeUnknownEffect(Schema.toCodecJson(schema));

const encoderOf =
  <S extends Codable>(schema: S) =>
  (value: S["Type"]): Effect.Effect<Schema.Json, Schema.SchemaError> =>
    Effect.flatMap(Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(value), toJson);

type ListDecoders = {
  readonly [C in CachedCollection]: (
    body: Schema.Json,
  ) => Effect.Effect<ListValue<C>, Schema.SchemaError>;
};

export const decodeList: ListDecoders = {
  contacts: decoderOf(COLLECTION_SCHEMAS.contacts.list),
  priceListItems: decoderOf(COLLECTION_SCHEMAS.priceListItems.list),
  expenses: decoderOf(COLLECTION_SCHEMAS.expenses.list),
  documents: decoderOf(COLLECTION_SCHEMAS.documents.list),
  bankMovements: decoderOf(COLLECTION_SCHEMAS.bankMovements.list),
};

type RecordDecoders = {
  readonly [C in GettableCollection]: (
    body: Schema.Json,
  ) => Effect.Effect<RecordValue<C>, Schema.SchemaError>;
};

export const decodeRecord: RecordDecoders = {
  contacts: decoderOf(COLLECTION_SCHEMAS.contacts.record),
  expenses: decoderOf(COLLECTION_SCHEMAS.expenses.record),
  documents: decoderOf(COLLECTION_SCHEMAS.documents.record),
  bankMovements: decoderOf(COLLECTION_SCHEMAS.bankMovements.record),
};

const encodeContacts = encoderOf(COLLECTION_SCHEMAS.contacts.record);
const encodeExpenses = encoderOf(COLLECTION_SCHEMAS.expenses.record);
const encodeDocuments = encoderOf(COLLECTION_SCHEMAS.documents.record);
const encodeBankMovements = encoderOf(COLLECTION_SCHEMAS.bankMovements.record);

export const encodeConfirmedView = (
  view: ConfirmedView,
): Effect.Effect<Schema.Json, Schema.SchemaError> => {
  switch (view.collection) {
    case "contacts":
      return encodeContacts(view.record);
    case "expenses":
      return encodeExpenses(view.record);
    case "documents":
      return encodeDocuments(view.record);
    case "bankMovements":
      return encodeBankMovements(view.record);
  }
};

export const isGettable = (collection: CachedCollection): collection is GettableCollection =>
  collection !== "priceListItems";

/** Everything the store does with one write kind, typed by that kind's input and value. */
export interface KindOps<I, V> {
  readonly collection: CachedCollection | null;
  readonly scopeOf: (userId: string, input: I) => StorageScope;
  readonly encode: (input: I) => Effect.Effect<Schema.Json, Schema.SchemaError>;
  readonly decodeValue: (body: Schema.Json) => Effect.Effect<V, Schema.SchemaError>;
  readonly aggregate: (input: I) => string | null;
  readonly target: (input: I) => TargetRef | null;
  readonly expectedRevision: (input: I) => number | null;
  readonly requestKey: (input: I) => string | null;
}

const opsWith = <I, P extends Codable, V extends Codable>(
  spec: Spec<I, P, V>,
  scopeOf: (userId: string, input: I) => StorageScope,
): KindOps<I, V["Type"]> => {
  const encode = encoderOf(spec.payload);
  return {
    collection: spec.collection,
    scopeOf,
    encode: (input) => encode(spec.payloadOf(input)),
    decodeValue: decoderOf(spec.value),
    aggregate: spec.aggregate,
    target: spec.target,
    expectedRevision: spec.expectedRevision,
    requestKey: spec.requestKey,
  };
};

const inWorkspace = <
  I extends { readonly workspaceId: WorkspaceId },
  P extends Codable,
  V extends Codable,
>(
  spec: Spec<I, P, V>,
) =>
  opsWith(spec, (userId, input) => ({ _tag: "Workspace", userId, workspaceId: input.workspaceId }));

const inAccount = <I, P extends Codable, V extends Codable>(spec: Spec<I, P, V>) =>
  opsWith(spec, (userId) => ({ _tag: "Account", userId }));

type KindTable = {
  readonly [K in IntentKind]: KindOps<WriteInput<K>, WriteValue<K>>;
};

export const KIND_OPS: KindTable = {
  "priceList.create": inWorkspace(INTENT_SPECS["priceList.create"]),
  "priceList.update": inWorkspace(INTENT_SPECS["priceList.update"]),
  "expenses.record": inWorkspace(INTENT_SPECS["expenses.record"]),
  "expenses.edit": inWorkspace(INTENT_SPECS["expenses.edit"]),
  "templates.create": inWorkspace(INTENT_SPECS["templates.create"]),
  "templates.update": inWorkspace(INTENT_SPECS["templates.update"]),
  "templates.removeSchedule": inWorkspace(INTENT_SPECS["templates.removeSchedule"]),
  "notifications.markRead": inAccount(INTENT_SPECS["notifications.markRead"]),
  "notifications.updatePreferences": inAccount(INTENT_SPECS["notifications.updatePreferences"]),
  "workspaceNotifications.updatePreferences": inWorkspace(
    INTENT_SPECS["workspaceNotifications.updatePreferences"],
  ),
  "workspaceWebhooks.updateWebhook": inWorkspace(INTENT_SPECS["workspaceWebhooks.updateWebhook"]),
  "bankMovements.updateFeed": inWorkspace(INTENT_SPECS["bankMovements.updateFeed"]),
  "contacts.create": inWorkspace(INTENT_SPECS["contacts.create"]),
  "contacts.update": inWorkspace(INTENT_SPECS["contacts.update"]),
  "documents.createDraft": inWorkspace(INTENT_SPECS["documents.createDraft"]),
  "documents.editDraft": inWorkspace(INTENT_SPECS["documents.editDraft"]),
  "documents.discardDraft": inWorkspace(INTENT_SPECS["documents.discardDraft"]),
  "workspace.updateSettings": inWorkspace(INTENT_SPECS["workspace.updateSettings"]),
  "branding.updateBranding": inWorkspace(INTENT_SPECS["branding.updateBranding"]),
  "account.updatePreferences": inAccount(INTENT_SPECS["account.updatePreferences"]),
};
