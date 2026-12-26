/** Stored shapes of an import session (ADR 0019). Their JSON holds ids and codes, never file text. */
import { EDITABLE_FIELDS, type SourceField } from "@kvitbit/adapters/importers";
import {
  ImportEditableField,
  ImportIncludeSchema,
  ImportItemKindSchema,
  ImportItemOutcome,
  ImportProviderIdSchema,
  ImportSessionState,
} from "@kvitbit/api-contract";
import {
  Action,
  Channel,
  DocumentId,
  IsoDate,
  Locale,
  Money,
  UserId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";
import {
  decodeStored,
  decodeWorkspaceId,
  encodeJson,
  encodeStored,
  parseJson,
  StoredUuid,
} from "../../persistence/codec";
import type { DbRow, DbValue } from "../../persistence/table";

export type SessionState = typeof ImportSessionState.Type;
export type ItemOutcome = typeof ImportItemOutcome.Type;

/** A record id read back from our own columns; older records can hold a UUIDv4. */
const stored = <A extends string>(brand: {
  readonly make: (value: string, options: { readonly disableChecks: true }) => A;
}) => {
  const decode = decodeStored(StoredUuid);
  return (value: string): A => brand.make(decode(value), { disableChecks: true });
};
export const documentId = stored(DocumentId);

/** Why an item is held. The view adds names and amounts from the current records. */
export const StoredIssue = Schema.Union([
  /** `locked`: an earlier import used this item's key, so no second document may be created. */
  Schema.TaggedStruct("NumberTaken", { existing: StoredUuid, locked: Schema.Boolean }),
  Schema.TaggedStruct("PossibleDuplicate", { existing: StoredUuid }),
  Schema.TaggedStruct("SavedWithDifferentNumber", { holder: Schema.NullOr(StoredUuid) }),
  Schema.TaggedStruct("AmbiguousPayment", { existing: Schema.NullOr(StoredUuid) }),
  Schema.TaggedStruct("InvalidField", { field: ImportEditableField, reason: Schema.String }),
  Schema.TaggedStruct("Unsupported", { reason: Schema.String }),
]);
export type StoredIssue = typeof StoredIssue.Type;

const Decision = Schema.Union([
  /** Not the similar record. `overpaysBy` is the overpayment the person accepted. */
  Schema.TaggedStruct("Separate", { overpaysBy: Schema.NullOr(Money) }),
  Schema.TaggedStruct("Renumber", { number: Schema.String }),
]);

const Edits = Schema.Struct({
  number: Schema.optionalKey(Schema.String),
  issuedOn: Schema.optionalKey(Schema.String),
  dueOn: Schema.optionalKey(Schema.String),
  taxableSupplyOn: Schema.optionalKey(Schema.String),
  paidOn: Schema.optionalKey(Schema.String),
  amount: Schema.optionalKey(Schema.String),
  total: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  ico: Schema.optionalKey(Schema.String),
  dic: Schema.optionalKey(Schema.String),
});
export type Edits = typeof Edits.Type;

const Label = Schema.Struct({
  number: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  total: Schema.NullOr(Money),
  date: Schema.NullOr(IsoDate),
});

const Session = Schema.Struct({
  id: StoredUuid,
  userId: UserId,
  provider: ImportProviderIdSchema,
  channel: Channel,
  locale: Locale,
  include: ImportIncludeSchema,
  grants: Schema.Array(Action),
  inputDigest: Schema.String,
  state: ImportSessionState,
  revision: Schema.Int,
  wake: Schema.Int,
  createdAt: Schema.String,
  activeAt: Schema.String,
  checkedAt: Schema.NullOr(Schema.String),
  closedAt: Schema.NullOr(Schema.String),
  openUntil: Schema.String,
  /** Nothing has moved for a while, so its worker may be gone. */
  quiet: Schema.Boolean,
});
const decodeSession = decodeStored(Session);
export type SessionRow = ReturnType<typeof toSession>;

const parseUnknown = parseJson(Schema.Unknown);
export const toSession = (row: DbRow) => ({
  ...decodeSession({
    id: row["id"],
    userId: row["user_id"],
    provider: row["provider"],
    channel: row["channel"],
    locale: row["locale"],
    include: parseUnknown(row["include"]),
    grants: parseUnknown(row["grants"]),
    inputDigest: row["input_digest"],
    state: row["state"],
    revision: Number(row["revision"]),
    wake: Number(row["wake"]),
    createdAt: row["created_at"],
    activeAt: row["active_at"],
    checkedAt: row["checked_at"],
    closedAt: row["closed_at"],
    openUntil: row["open_until"],
    quiet: row["quiet"],
  }),
  workspaceId: decodeWorkspaceId(row["workspace_id"]),
});

const nullable =
  <A>(parse: (value: DbValue) => A) =>
  (value: DbValue): A | null =>
    value === null || value === undefined ? null : parse(value);

const LabelJson = Schema.toCodecJson(Label);
const DecisionJson = Schema.toCodecJson(Decision);
const parseLabel = nullable(parseJson(LabelJson));
const parseDecision = nullable(parseJson(DecisionJson));
const parseIssue = nullable(parseJson(StoredIssue));
const parseEdits = nullable(parseJson(Edits));
export const encodeLabel = encodeStored(LabelJson);
const encodeDecision = encodeStored(DecisionJson);

const Item = Schema.Struct({
  key: Schema.String,
  position: Schema.Int,
  kind: ImportItemKindSchema,
  fileId: StoredUuid,
  parent: Schema.NullOr(Schema.String),
  outcome: ImportItemOutcome,
  recordId: Schema.NullOr(StoredUuid),
  aliasId: Schema.NullOr(StoredUuid),
  attempt: Schema.NullOr(StoredUuid),
  operation: Schema.NullOr(Schema.String),
  identity: Schema.NullOr(Schema.String),
});
const decodeItem = decodeStored(Item);
export type ItemRow = ReturnType<typeof toItem>;

export const toItem = (row: DbRow) => ({
  ...decodeItem({
    key: row["key"],
    position: row["position"],
    kind: row["kind"],
    fileId: row["file_id"],
    parent: row["parent"],
    outcome: row["outcome"],
    recordId: row["record_id"],
    aliasId: row["alias_id"],
    attempt: row["attempt"],
    operation: row["operation"],
    identity: row["identity"],
  }),
  label: parseLabel(row["label"]),
  edits: parseEdits(row["edits"]),
  decision: parseDecision(row["decision"]),
  issue: parseIssue(row["issue"]),
});

/** The parts of an item a decision or the worker changes. Absent fields keep their value. */
export type ItemPatch = Partial<
  Pick<
    ItemRow,
    | "outcome"
    | "label"
    | "edits"
    | "decision"
    | "issue"
    | "recordId"
    | "aliasId"
    | "attempt"
    | "operation"
    | "identity"
  >
>;

const json = <A>(value: A | null, encode: (value: A) => unknown): string | null =>
  value === null ? null : encodeJson(encode(value));

const COLUMNS = {
  outcome: "outcome",
  recordId: "record_id",
  aliasId: "alias_id",
  attempt: "attempt",
  operation: "operation",
  identity: "identity",
} as const;

/** A patch as column values. */
export const patchColumns = (patch: ItemPatch): DbRow => {
  const columns: Record<string, DbValue> = {};
  for (const field of [
    "outcome",
    "recordId",
    "aliasId",
    "attempt",
    "operation",
    "identity",
  ] as const) {
    if (patch[field] !== undefined) columns[COLUMNS[field]] = patch[field];
  }
  if (patch.label !== undefined) columns["label"] = json(patch.label, encodeLabel);
  if (patch.edits !== undefined) columns["edits"] = json(patch.edits, (edits) => edits);
  if (patch.decision !== undefined) columns["decision"] = json(patch.decision, encodeDecision);
  if (patch.issue !== undefined) columns["issue"] = json(patch.issue, (issue) => issue);
  return columns;
};

const CLOSED: ReadonlyArray<SessionState> = ["completed", "abandoned", "expired"];
export const isClosed = (state: SessionState): boolean => Arr.contains(CLOSED, state);

const SETTLED: ReadonlyArray<ItemOutcome> = ["added", "matched", "already_recorded", "skipped"];
export const isSettled = (outcome: ItemOutcome): boolean => Arr.contains(SETTLED, outcome);

export const isEditable = ({
  kind,
  field,
}: {
  readonly kind: ItemRow["kind"];
  readonly field: SourceField;
}): boolean => Arr.contains(EDITABLE_FIELDS[kind], field);

/** The nearest item up the chain that is held for a reason of its own. */
export const blockerOf = ({
  item,
  items,
}: {
  readonly item: ItemRow;
  readonly items: ReadonlyMap<string, ItemRow>;
}): ItemRow | null => {
  let parent = item.parent === null ? undefined : items.get(item.parent);
  while (parent !== undefined && parent.issue === null) {
    parent = parent.parent === null ? undefined : items.get(parent.parent);
  }
  return parent ?? null;
};

/** Skipping an item skips everything that depends on it, including rows a later file adds. */
export const isUnderSkipped = ({
  items,
  parent,
}: {
  readonly items: ReadonlyMap<string, ItemRow>;
  readonly parent: string | null;
}): boolean => {
  const row = parent === null ? undefined : items.get(parent);
  if (row === undefined) return false;
  return row.outcome === "skipped" || isUnderSkipped({ items, parent: row.parent });
};
