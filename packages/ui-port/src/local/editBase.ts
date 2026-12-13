import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { databaseName, type IntentKind, type StorageScope } from "./schema";

const record = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json));

// Share links, delivery history and payment instructions are never part of a draft edit.
export const editBase =
  (kind: IntentKind) =>
  (body: Schema.Json): Schema.Json => {
    if (kind !== "documents.editDraft") return body;
    const draft = record(body);
    if (Option.isNone(draft)) return null;
    return { ...draft.value, share: null, paymentQr: null, deliveries: [], related: [] };
  };

export const baseKey =
  (scope: StorageScope) => (collection: string, id: string, revision: number) =>
    `${databaseName(scope)}/${collection}/${id}/${revision}`;
