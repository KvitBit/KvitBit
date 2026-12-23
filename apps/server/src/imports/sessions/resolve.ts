/**
 * Applies a person's decisions (ADR 0019, rules I2, I4 and I9). Each resolution is judged against
 * the ones before it in the same request; one that cannot stand rejects them all.
 */
import type { SourceField } from "@kvitbit/adapters/importers";
import { ImportEditableField, type ImportResolution } from "@kvitbit/api-contract";
import { can } from "@kvitbit/core";
import {
  Conflict,
  type ConflictReason,
  CoreError,
  Forbidden,
  Invalid,
  type Money,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { IDLE, invalidIssue } from "./issues";
import {
  documentId,
  type Edits,
  type ItemPatch,
  type ItemRow,
  isEditable,
  isSettled,
  type StoredIssue,
} from "./model";
import { contactId } from "./records";
import { type OpenFile, planOf } from "./sources";
import { applyPatches } from "./store";
import { customerOf, paymentFacts, planItem, type SessionState, splitFor } from "./view";

/** Why a resolution cannot be saved. `error` is what the endpoint that saves answers with. */
class Rejected extends Schema.TaggedError<Rejected, { readonly brand: unique symbol }>()(
  "Rejected",
  { field: Schema.NullOr(ImportEditableField), reason: Schema.String, error: CoreError },
) {}

type Change = readonly [key: string, patch: ItemPatch];

export interface Deciding extends SessionState {
  readonly files: ReadonlyArray<OpenFile>;
}

const conflicting = (reason: ConflictReason) =>
  Effect.fail(
    Rejected.make({ field: null, reason: `conflict.${reason}`, error: Conflict.make({ reason }) }),
  );

/** What the person saw is no longer true; the client reads the session again. */
const outdated = ({ session }: SessionState) =>
  Effect.fail(
    Rejected.make({
      field: null,
      reason: "conflict.revision_changed",
      error: Conflict.make({ reason: "revision_changed", currentRevision: session.revision }),
    }),
  );

const badValue = (field: SourceField, reason: string) =>
  Effect.fail(
    Rejected.make({
      field,
      reason,
      error: Invalid.make({
        issues: [{ path: [field], code: "request.malformed", params: { reason } }],
      }),
    }),
  );

const numberTaken = () =>
  Effect.fail(
    Rejected.make({
      field: "number",
      reason: "import.number_taken",
      error: Conflict.make({ reason: "duplicate" }),
    }),
  );

const RUN_AGAIN: ItemPatch = { ...IDLE, outcome: "pending", issue: null };

const descendantsOf = (
  items: ReadonlyMap<string, ItemRow>,
  key: string,
): ReadonlyArray<ItemRow> => {
  const under = new Set([key]);
  // Parents come before their dependents, so one pass finds every level.
  return Arr.filter(Arr.fromIterable(items.values()), (item) => {
    if (item.parent === null || !under.has(item.parent)) return false;
    under.add(item.key);
    return true;
  });
};

/** Items that waited only for this one run again; those with an issue of their own stay. */
const release = (items: ReadonlyMap<string, ItemRow>, key: string): ReadonlyArray<Change> =>
  Arr.flatMap(descendantsOf(items, key), (item) =>
    item.outcome === "held" && item.issue === null ? [[item.key, RUN_AGAIN] as const] : [],
  );

const runAgain = (
  { items }: SessionState,
  key: string,
  patch: ItemPatch,
): ReadonlyArray<Change> => [[key, { ...RUN_AGAIN, ...patch }], ...release(items, key)];

type HeldAs<Tag extends StoredIssue["_tag"]> = ItemRow & {
  readonly issue: Extract<StoredIssue, { readonly _tag: Tag }>;
};

const isHeldAs = <Tag extends StoredIssue["_tag"]>(
  item: ItemRow,
  tags: ReadonlyArray<Tag>,
): item is HeldAs<Tag> => item.issue !== null && Arr.some(tags, (tag) => tag === item.issue?._tag);

type Resolution<Tag extends ImportResolution["_tag"]> = Extract<
  ImportResolution,
  { readonly _tag: Tag }
>;

const useExisting = Effect.fn("ImportSessions.useExisting")(function* (
  state: Deciding,
  item: ItemRow,
  { document, payments: echoed }: Resolution<"UseExisting">,
) {
  if (!isHeldAs(item, ["NumberTaken", "PossibleDuplicate"]))
    return yield* conflicting("illegal_transition");
  if (item.issue.existing !== document) return yield* outdated(state);
  const existing = yield* state.records.get(documentId(item.issue.existing));
  const { matches } = yield* splitFor(state, item.key, existing);
  const isSame =
    matches.length === echoed.length &&
    Arr.every(matches, ({ key, effect }) =>
      Arr.some(echoed, (seen) => seen.key === key && seen.effect === effect),
    );
  if (!isSame) return yield* outdated(state);
  const recorded = Arr.flatMap(
    matches,
    (match): ReadonlyArray<Change> =>
      match.effect === "already_recorded"
        ? [
            [
              match.key,
              { ...IDLE, outcome: "already_recorded", issue: null, recordId: match.existing },
            ],
          ]
        : [],
  );
  const matched: ItemPatch = {
    ...IDLE,
    outcome: "matched",
    issue: null,
    decision: null,
    recordId: item.issue.existing,
  };
  return [
    [item.key, matched],
    ...release(state.items, item.key),
    ...recorded,
  ] satisfies ReadonlyArray<Change>;
});

const importSeparately = (state: Deciding, item: ItemRow) =>
  isHeldAs(item, ["PossibleDuplicate"])
    ? Effect.succeed(
        runAgain(state, item.key, { decision: { _tag: "Separate", overpaysBy: null } }),
      )
    : conflicting("illegal_transition");

const editsOf = Effect.fn("ImportSessions.editsOf")(function* (
  item: ItemRow,
  edits: Resolution<"Edit">["edits"],
) {
  let merged: Edits = item.edits ?? {};
  for (const { field, value } of edits) {
    if (!isEditable({ kind: item.kind, field }))
      return yield* badValue(field, "import.field_not_editable");
    merged = { ...merged, [field]: Str.trim(value) };
  }
  return merged;
});

/** Another open document of the import already has this number. */
const isNumberInImport = (state: SessionState, key: string, kind: string, number: string) =>
  Arr.some(state.plan.items, (other) => {
    if (other.kind !== "document" || other.key === key || other.row?.kind !== kind) return false;
    const outcome = state.items.get(other.key)?.outcome;
    return outcome !== undefined && !isSettled(outcome) && Str.trim(other.row.number) === number;
  });

/** Checks an edited document with the core before it is saved, so the field can say why. */
const checkDocument = Effect.fn("ImportSessions.checkDocument")(function* (
  state: SessionState,
  key: string,
  isEdited: (field: SourceField) => boolean,
) {
  const item = planItem({ state, key });
  if (item?.kind !== "document" || item.row === null) return;
  const { row } = item;
  if (isEdited("number")) {
    const number = Str.trim(row.number);
    if ((yield* state.records.numberHolder(row.kind, number)) !== null) return yield* numberTaken();
    if (isNumberInImport(state, key, row.kind, number))
      return yield* badValue("number", "import.duplicate_number");
  }
  const customer = yield* customerOf(state, item.parent, row.contactExternalId);
  if (customer === null) return;
  const issue = yield* state.records.preview(row, contactId(customer)).pipe(
    Effect.as(null),
    Effect.catchTags({
      Invalid: (error) => Effect.succeed(invalidIssue({ kind: "document", error })),
      NotFound: () => Effect.succeed(null),
    }),
  );
  if (issue?._tag === "InvalidField" && isEdited(issue.field))
    return yield* badValue(issue.field, issue.reason);
});

const edit = Effect.fn("ImportSessions.edit")(function* (
  state: Deciding,
  item: ItemRow,
  resolution: Resolution<"Edit">,
) {
  const isOpen =
    isHeldAs(item, ["InvalidField", "PossibleDuplicate"]) ||
    (isHeldAs(item, ["NumberTaken"]) && !item.issue.locked);
  if (!isOpen) return yield* conflicting("illegal_transition");
  const edits = yield* editsOf(item, resolution.edits);
  const changes = runAgain(state, item.key, { edits });
  const items = applyPatches({ items: state.items, changes });
  const next = { ...state, items, plan: planOf({ ...state, items }) };
  const isEdited = (field: SourceField) => Arr.some(resolution.edits, (e) => e.field === field);
  const edited = planItem({ state: next, key: item.key });
  const problem = edited?.problem ?? null;
  // Another invalid field stays open as the item's next issue.
  if (problem?._tag === "InvalidField" && isEdited(problem.field))
    return yield* badValue(problem.field, problem.reason);
  yield* checkDocument(next, item.key, isEdited);
  // Lists name the row as it is now corrected.
  return Arr.map(changes, ([key, patch]) =>
    key === item.key && edited !== null
      ? ([key, { ...patch, label: edited.label }] as const)
      : ([key, patch] as const),
  );
});

const keepSavedNumber = (state: Deciding, item: ItemRow) =>
  isHeldAs(item, ["SavedWithDifferentNumber"])
    ? Effect.succeed<ReadonlyArray<Change>>([
        [item.key, { ...IDLE, outcome: "matched", issue: null, decision: null }],
        ...release(state.items, item.key),
      ])
    : conflicting("illegal_transition");

const changeSavedNumber = Effect.fn("ImportSessions.changeSavedNumber")(function* (
  state: Deciding,
  item: ItemRow,
  resolution: Resolution<"ChangeSavedNumber">,
) {
  const planned = planItem({ state, key: item.key });
  if (!isHeldAs(item, ["SavedWithDifferentNumber"]) || planned?.kind !== "document")
    return yield* conflicting("illegal_transition");
  if (!can(state.caller, "document.overrideNumber"))
    return yield* Rejected.make({
      field: null,
      reason: "forbidden",
      error: Forbidden.make({ action: "document.overrideNumber" }),
    });
  const number = Str.trim(resolution.number);
  if (number === "") return yield* badValue("number", "import.missing_value");
  const kind = planned.row?.kind ?? "invoice";
  const holder = yield* state.records.numberHolder(kind, number);
  if (holder !== null && holder !== item.recordId) return yield* numberTaken();
  return runAgain(state, item.key, { decision: { _tag: "Renumber", number } });
});

const samePayment = Effect.fn("ImportSessions.samePayment")(function* (
  state: Deciding,
  item: ItemRow,
  { payment }: Resolution<"SamePayment">,
) {
  if (!isHeldAs(item, ["AmbiguousPayment"])) return yield* conflicting("illegal_transition");
  const facts = yield* paymentFacts(state, item.key);
  // Each existing payment accounts for one imported payment only.
  if (facts === null || !Arr.some(facts.target.existing, ({ id }) => id === payment))
    return yield* outdated(state);
  return [
    [
      item.key,
      { ...IDLE, outcome: "already_recorded", issue: null, decision: null, recordId: payment },
    ],
  ] satisfies ReadonlyArray<Change>;
});

const sameMoney = (left: Money, right: Money): boolean =>
  left.currency === right.currency && BigDecimal.equals(left.amount, right.amount);

const separatePayment = Effect.fn("ImportSessions.separatePayment")(function* (
  state: Deciding,
  item: ItemRow,
  { overpaysBy }: Resolution<"SeparatePayment">,
) {
  if (!isHeldAs(item, ["AmbiguousPayment"])) return yield* conflicting("illegal_transition");
  const facts = yield* paymentFacts(state, item.key);
  if (facts === null) return yield* outdated(state);
  const current = facts.overpaysBy;
  if (current !== null && (overpaysBy === undefined || !sameMoney(current, overpaysBy)))
    return yield* outdated(state);
  return runAgain(state, item.key, { decision: { _tag: "Separate", overpaysBy: current } });
});

const skip = (state: Deciding, item: ItemRow): ReadonlyArray<Change> => {
  const skipped: ItemPatch = {
    ...IDLE,
    outcome: "skipped",
    issue: null,
    decision: null,
    recordId: null,
  };
  return Arr.map(
    [
      item,
      ...Arr.filter(descendantsOf(state.items, item.key), ({ outcome }) => outcome === "held"),
    ],
    ({ key }) => [key, skipped] as const,
  );
};

/** The changes one resolution makes. Reads only. */
const judge = Effect.fn("ImportSessions.judge")(function* (
  state: Deciding,
  resolution: ImportResolution,
) {
  const item = state.items.get(resolution.key);
  if (item === undefined || item.outcome !== "held" || item.issue === null)
    return yield* conflicting("illegal_transition");
  switch (resolution._tag) {
    case "UseExisting":
      return yield* useExisting(state, item, resolution);
    case "ImportSeparately":
      return yield* importSeparately(state, item);
    case "Edit":
      return yield* edit(state, item, resolution);
    case "KeepSavedNumber":
      return yield* keepSavedNumber(state, item);
    case "ChangeSavedNumber":
      return yield* changeSavedNumber(state, item, resolution);
    case "SamePayment":
      return yield* samePayment(state, item, resolution);
    case "SeparatePayment":
      return yield* separatePayment(state, item, resolution);
    case "Skip":
      return skip(state, item);
  }
});

const after = (state: Deciding, changes: ReadonlyArray<Change>): Deciding => {
  const items = applyPatches({ items: state.items, changes });
  const isEdited = Arr.some(changes, ([, patch]) => patch.edits !== undefined);
  return { ...state, items, plan: isEdited ? planOf({ ...state, items }) : state.plan };
};

/** All changes of a request, or the first reason it cannot be saved. */
export const judgeAll = Effect.fn("ImportSessions.judgeAll")(function* (
  initial: Deciding,
  resolutions: ReadonlyArray<ImportResolution>,
) {
  let state = initial;
  const changes: Array<Change> = [];
  for (const resolution of resolutions) {
    const next = yield* judge(state, resolution);
    changes.push(...next);
    state = after(state, next);
  }
  return changes;
});

/** Judges every resolution and reports each problem; a rejected one changes nothing for the next. */
export const checkAll = Effect.fn("ImportSessions.checkAll")(function* (
  initial: Deciding,
  resolutions: ReadonlyArray<ImportResolution>,
) {
  let state = initial;
  const results: Array<{
    readonly key: string;
    readonly problem: { readonly field: SourceField | null; readonly reason: string } | null;
  }> = [];
  for (const resolution of resolutions) {
    const result = yield* judge(state, resolution).pipe(
      Effect.map((changes) => ({ changes, problem: null })),
      Effect.catchTag("Rejected", ({ field, reason }) =>
        Effect.succeed({ changes: [], problem: { field, reason } }),
      ),
    );
    results.push({ key: resolution.key, problem: result.problem });
    state = after(state, result.changes);
  }
  return results;
});
