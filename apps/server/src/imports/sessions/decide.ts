/**
 * Decides and writes one item of a session (ADR 0019, rules I1 to I4). Reads that can hold the item
 * come first; the write itself is the bundle runner's, under the run's fence.
 */
import {
  type ItemWrite,
  type LinkedContact,
  makeSessionItems,
  type PlanContact,
  type PlanDocument,
  type PlanExpense,
  type PlanItem,
  type PlanPayment,
} from "@kvitbit/adapters/importers";
import {
  type Contacts,
  type CoreError,
  type Documents,
  type Expenses,
  Forbidden,
  type MemberCaller,
  type Money,
  type Payments,
  type Unavailable,
} from "@kvitbit/domain/contract";
import { overpayment } from "@kvitbit/domain/engines";
import { ReplayOnly } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { held, invalidIssue, matched, unsupported, type Verdict } from "./issues";
import { documentId, type ItemRow, type SessionRow, type StoredIssue } from "./model";
import {
  contactId,
  expenseId,
  type PaymentTarget,
  type PlannedPayment,
  type PlanRow,
  paymentAmount,
  type Records,
  split,
} from "./records";

/** The journal's current write; `fenced` when the database refused it. */
interface Fence {
  current: { fenced: boolean } | undefined;
}

export interface DecideContext {
  readonly caller: MemberCaller;
  readonly session: SessionRow;
  readonly plan: ReadonlyArray<PlanItem>;
  readonly items: ReadonlyMap<string, ItemRow>;
  readonly records: Records;
  readonly observe: Parameters<typeof makeSessionItems>[0]["observe"];
  readonly fence: Fence;
  /** Whether this run still holds its lease. */
  readonly isLive: Effect.Effect<boolean, Unavailable>;
}

const SAVED_EARLIER = unsupported("import.saved_earlier");

const refusedIssue = (reason: string): StoredIssue =>
  // The key was used by a save that is not on record, so this row may exist already.
  reason === "conflict.idempotency_mismatch" ? SAVED_EARLIER : unsupported(reason);

const sameMoney = (left: Money | null, right: Money | null): boolean =>
  left === null || right === null
    ? left === right
    : left.currency === right.currency && BigDecimal.equals(left.amount, right.amount);

/** Payments of one target that are still open, so they compete for its existing payments. */
export const openPayments = ({
  parent,
  plan,
  items,
}: {
  readonly parent: string;
  readonly plan: ReadonlyArray<PlanItem>;
  readonly items: ReadonlyMap<string, ItemRow>;
}): ReadonlyArray<PlannedPayment> =>
  Arr.flatMap(plan, (item) => {
    if (item.kind !== "payment" || item.parent !== parent || item.row === null) return [];
    const row = items.get(item.key);
    const undecided =
      row !== undefined &&
      (row.outcome === "pending" || row.outcome === "saving" || row.outcome === "held") &&
      row.decision === null;
    return undecided ? [{ key: item.key, row: item.row }] : [];
  });

type Prior =
  | { readonly _tag: "None" }
  /** An earlier import used the key and left no record id: only a replay may touch it. */
  | { readonly _tag: "Locked" }
  | { readonly _tag: "Verdict"; readonly verdict: Verdict };

const NONE: Prior = { _tag: "None" };

type ItemWrites = ReturnType<typeof makeSessionItems>;

interface Writes extends DecideContext {
  readonly api: ItemWrites;
}

const makeWrites = (ctx: DecideContext): Writes => {
  const { caller, session, plan, observe } = ctx;
  const { provider, include } = session;
  return { ...ctx, api: makeSessionItems({ caller, provider, include, items: plan, observe }) };
};

const parentOf = ({ items }: DecideContext, item: PlanItem): ItemRow | null =>
  item.parent === null ? null : (items.get(item.parent) ?? null);

/** A row without its own id, saved by an import from before rows were named by their contents. */
const savedByPosition = Effect.fn("ImportSessions.savedByPosition")(function* (
  ctx: DecideContext,
  item: PlanItem,
) {
  if (item.sourceId === item.externalId || item.kind === "payment") return NONE;
  const { records } = ctx;
  const old = yield* records.proof(records.keyOf(item, item.sourceId, parentOf(ctx, item)));
  if (old === null || old.record === null) return NONE;
  return (yield* records.isSameRow(item, item.kind, old.record))
    ? ({ _tag: "Verdict", verdict: matched(old.record) } satisfies Prior)
    : NONE;
});

/** What an earlier import proves about this row (rule I3). */
const earlier = Effect.fn("ImportSessions.earlier")(function* (ctx: DecideContext, item: PlanItem) {
  const { records } = ctx;
  const proof = yield* records.proof(records.keyOf(item, item.externalId, parentOf(ctx, item)));
  if (proof === null) return yield* savedByPosition(ctx, item);
  if (proof.record === null) return { _tag: "Locked" } satisfies Prior;
  const isThere = item.kind === "payment" || (yield* records.exists(item.kind, proof.record));
  const verdict = isThere ? matched(proof.record) : held(SAVED_EARLIER);
  return { _tag: "Verdict", verdict } satisfies Prior;
});

/** A fenced write lost its key to another import, unless this worker lost its own lease. */
const lostRace = Effect.fn("ImportSessions.lostRace")(function* ({ fence, isLive }: DecideContext) {
  if (!(yield* isLive)) return yield* Effect.die("import_lease_lost");
  fence.current = undefined;
  return null;
});

const isLostPermission = (result: ItemWrite | null): boolean =>
  result?._tag === "Refused" && result.reason === "forbidden" && result.record === null;

/** Runs a write; null when another import committed the same key first. */
const attempt = <R>(
  ctx: DecideContext,
  write: Effect.Effect<ItemWrite, Unavailable, R>,
  replayOnly: boolean,
) =>
  write.pipe(
    Effect.provideService(ReplayOnly, replayOnly),
    Effect.catchTag("Unavailable", (error) =>
      ctx.fence.current?.fenced === true ? lostRace(ctx) : Effect.fail(error),
    ),
    Effect.filterOrElse(
      (result) => !isLostPermission(result),
      () => Effect.fail(Forbidden.make({ action: "import.run" })),
    ),
  );

/** A contact the row names, from this session or from an earlier import. */
const linkedContact = Effect.fn("ImportSessions.linkedContact")(function* (
  ctx: DecideContext,
  item: PlanItem,
  externalId: string | undefined,
) {
  const { records } = ctx;
  const parent = parentOf(ctx, item);
  if (parent !== null)
    return parent.recordId === null
      ? null
      : ({
          id: contactId(parent.recordId),
          alias: parent.aliasId === null ? null : contactId(parent.aliasId),
        } satisfies LinkedContact);
  if (externalId === undefined || externalId === "") return null;
  const proof = yield* records.proof(records.contactKey(externalId));
  if (proof === null || proof.record === null) return null;
  return (yield* records.exists("contact", proof.record))
    ? ({ id: contactId(proof.record), alias: null } satisfies LinkedContact)
    : null;
});

const saved = (result: Extract<ItemWrite, { record: string; alias: string | null }>): Verdict => ({
  _tag: "Saved",
  outcome: result._tag === "Added" ? "added" : "matched",
  record: result.record,
  alias: result.alias,
});

type Refused = Extract<ItemWrite, { _tag: "Refused" }>;

/**
 * Proof, then the write. `onRefused` explains a refusal; a write that lost the race for its key is
 * decided by the proof the winner left.
 */
const save = Effect.fn("ImportSessions.save")(function* <R, E, R2>(
  writes: Writes,
  item: PlanItem,
  prior: Prior,
  write: Effect.Effect<ItemWrite, Unavailable, R>,
  onRefused: (refused: Refused, locked: boolean) => Effect.Effect<Verdict, E, R2>,
) {
  const locked = prior._tag === "Locked";
  const result = yield* attempt(writes, write, locked);
  if (result === null) {
    const winner = yield* earlier(writes, item);
    return winner._tag === "Verdict" ? winner.verdict : held(SAVED_EARLIER);
  }
  if (result._tag === "Invalid")
    return held(invalidIssue({ kind: item.kind, error: result.error }));
  if (result._tag === "Refused") return yield* onRefused(result, locked);
  return saved(result);
});

const decideContact = Effect.fn("ImportSessions.contact")(function* (
  writes: Writes,
  item: PlanContact,
  row: PlanRow<PlanContact>,
  ordinal: number,
) {
  const prior = yield* earlier(writes, item);
  if (prior._tag === "Verdict") return prior.verdict;
  return yield* save(
    writes,
    item,
    prior,
    writes.api.contact(row, ordinal),
    Effect.fnUntraced(function* (refused, locked) {
      if (locked) {
        const named = yield* writes.records.contactNamed(row.name);
        return named === null ? held(SAVED_EARLIER) : matched(named);
      }
      return held(
        refused.reason === "conflict.duplicate"
          ? { _tag: "InvalidField", field: "ico", reason: refused.reason }
          : refusedIssue(refused.reason),
      );
    }),
  );
});

/** A saved record under this item's key: accept it, or let the person fix its number (I3). */
const savedDocument = Effect.fn("ImportSessions.savedDocument")(function* (
  { records }: DecideContext,
  record: string,
  row: PlanRow<PlanDocument>,
  number: string,
) {
  const current = yield* records.get(documentId(record));
  if (current.number === Str.trim(row.number)) return matched(record);
  const holder = yield* records.numberHolder(row.kind, number);
  return {
    _tag: "Held",
    issue: { _tag: "SavedWithDifferentNumber", holder: holder === record ? null : holder },
    record,
  } satisfies Verdict;
});

/** The existing document a person has to compare before this one may be saved (rule I2). */
const documentConflict = Effect.fn("ImportSessions.documentConflict")(function* (
  { records, items }: DecideContext,
  item: PlanDocument,
  row: PlanRow<PlanDocument>,
  customer: LinkedContact,
) {
  const imported = yield* records.preview(row, customer.id);
  const holder = yield* records.numberHolder(row.kind, row.number);
  if (holder !== null)
    return { _tag: "NumberTaken", existing: holder, locked: false } satisfies StoredIssue;
  const current = items.get(item.key);
  if (current?.decision?._tag === "Separate") return null;
  const parent = item.parent === null ? undefined : items.get(item.parent);
  // A contact this session has just created has no older documents.
  if (parent?.outcome === "added") return null;
  const existing = yield* records.similar(imported, items);
  return existing === null ? null : ({ _tag: "PossibleDuplicate", existing } satisfies StoredIssue);
});

const refusedDocument = Effect.fn("ImportSessions.refusedDocument")(function* (
  ctx: DecideContext,
  row: PlanRow<PlanDocument>,
  refused: Refused,
  locked: boolean,
) {
  if (refused.record !== null) return yield* savedDocument(ctx, refused.record, row, row.number);
  const duplicate = refused.reason === "conflict.duplicate";
  if (!(locked || duplicate)) return held(refusedIssue(refused.reason));
  const holder = yield* ctx.records.numberHolder(row.kind, row.number);
  if (holder !== null) return held({ _tag: "NumberTaken", existing: holder, locked });
  return held(
    locked
      ? SAVED_EARLIER
      : { _tag: "InvalidField", field: "number", reason: "import.number_taken" },
  );
});

const renumber = Effect.fn("ImportSessions.renumber")(function* (
  writes: Writes,
  item: PlanDocument,
  row: PlanRow<PlanDocument>,
  ordinal: number,
  target: { readonly record: string; readonly number: string },
) {
  const result = yield* attempt(
    writes,
    writes.api.renumber(
      {
        externalId: item.externalId,
        document: documentId(target.record),
        number: target.number,
      },
      ordinal,
    ),
    false,
  );
  if (result !== null && (result._tag === "Added" || result._tag === "Matched"))
    return matched(target.record);
  return yield* savedDocument(writes, target.record, row, target.number);
});

/** A document the person has to look at, unless an import from before `import_effects` saved it. */
const conflicting = Effect.fn("ImportSessions.conflicting")(function* <R>(
  writes: Writes,
  row: PlanRow<PlanDocument>,
  write: Effect.Effect<ItemWrite, Unavailable, R>,
  conflict: StoredIssue,
) {
  const replayed = yield* attempt(writes, write, true);
  if (replayed !== null && (replayed._tag === "Added" || replayed._tag === "Matched"))
    return saved(replayed);
  return replayed?._tag === "Refused" && replayed.record !== null
    ? yield* savedDocument(writes, replayed.record, row, row.number)
    : held(conflict);
});

const saveDocument = Effect.fn("ImportSessions.saveDocument")(function* (
  writes: Writes,
  item: PlanDocument,
  row: PlanRow<PlanDocument>,
  ordinal: number,
) {
  const customer = yield* linkedContact(writes, item, row.contactExternalId);
  if (customer === null) return held(unsupported("document.missing_contact"));
  const prior = yield* earlier(writes, item);
  if (prior._tag === "Verdict") return prior.verdict;
  const write = writes.api.document(row, customer, ordinal);
  const conflict =
    prior._tag === "None" ? yield* documentConflict(writes, item, row, customer) : null;
  if (conflict !== null) return yield* conflicting(writes, row, write, conflict);
  return yield* save(writes, item, prior, write, (refused, locked) =>
    refusedDocument(writes, row, refused, locked),
  );
});

const decideDocument = Effect.fn("ImportSessions.document")(function* (
  writes: Writes,
  item: PlanDocument,
  row: PlanRow<PlanDocument>,
  ordinal: number,
) {
  const current = writes.items.get(item.key);
  const record = current?.recordId ?? null;
  if (current?.decision?._tag !== "Renumber" || record === null)
    return yield* saveDocument(writes, item, row, ordinal);
  const { number } = current.decision;
  return yield* renumber(writes, item, row, ordinal, { record, number });
});

const decideExpense = Effect.fn("ImportSessions.expense")(function* (
  writes: Writes,
  item: PlanExpense,
  row: PlanRow<PlanExpense>,
  ordinal: number,
) {
  const prior = yield* earlier(writes, item);
  if (prior._tag === "Verdict") return prior.verdict;
  const supplier = yield* linkedContact(writes, item, row.supplierExternalId);
  return yield* save(
    writes,
    item,
    prior,
    writes.api.expense(row, supplier, ordinal),
    (refused, locked) =>
      Effect.sync(() => held(locked ? SAVED_EARLIER : refusedIssue(refused.reason))),
  );
});

/** Rule I4 for one payment: null when it may be recorded. */
const paymentConflict = (
  ctx: DecideContext,
  item: PlanPayment,
  row: PlanRow<PlanPayment>,
  parent: ItemRow,
  target: PaymentTarget,
): Verdict | null => {
  const isDocument = parent.kind === "document";
  const review = (existing: string | null): Verdict =>
    held(
      isDocument ? { _tag: "AmbiguousPayment", existing } : unsupported("import.payment_ambiguous"),
    );
  const decision = ctx.items.get(item.key)?.decision ?? null;
  if (decision?._tag === "Separate") {
    const over = overpayment({ amount: paymentAmount(row), outstanding: target.outstanding });
    return over === null || sameMoney(over, decision.overpaysBy) ? null : review(null);
  }
  // Payments of a document this session created are the source's own.
  if (parent.outcome === "added" && target.existing.length === 0) return null;
  const { matches } = split({
    payments: openPayments({ parent: parent.key, plan: ctx.plan, items: ctx.items }),
    target,
  });
  const match = Option.getOrNull(Arr.findFirst(matches, ({ key }) => key === item.key));
  if (match === null || match.effect === "add") return null;
  if (match.effect === "review" || match.existing === null) return review(match.existing);
  return { _tag: "Saved", outcome: "already_recorded", record: match.existing, alias: null };
};

/** The payments of the document or expense a payment belongs to; null for a cancelled document. */
const paymentTarget = Effect.fn("ImportSessions.paymentTarget")(function* (
  { records, items }: DecideContext,
  row: PlanRow<PlanPayment>,
  parent: Pick<ItemRow, "kind">,
  record: string,
) {
  if (parent.kind !== "document") {
    const expense = expenseId(record);
    const target = yield* records.expensePayments(expense, paymentAmount(row), items);
    return { id: { expense }, target };
  }
  const document = documentId(record);
  const view = yield* records.get(document);
  if (view.status === "cancelled") return null;
  return { id: { document }, target: yield* records.documentPayments(view, items) };
});

const decidePayment = Effect.fn("ImportSessions.payment")(function* (
  writes: Writes,
  item: PlanPayment,
  row: PlanRow<PlanPayment>,
  ordinal: number,
) {
  const parent = parentOf(writes, item);
  if (parent === null || parent.recordId === null) return held(unsupported("import.failed"));
  const prior = yield* earlier(writes, item);
  if (prior._tag === "Verdict") return prior.verdict;
  const found = yield* paymentTarget(writes, row, parent, parent.recordId);
  if (found === null) return held(unsupported("import.document_cancelled"));
  const conflict = paymentConflict(writes, item, row, parent, found.target);
  if (conflict !== null && prior._tag === "None") return conflict;
  const unproven = conflict?._tag === "Saved" ? conflict : held(SAVED_EARLIER);
  return yield* save(
    writes,
    item,
    prior,
    writes.api.payment(row, found.id, ordinal),
    (refused, locked) =>
      Effect.sync(() => (locked ? unproven : held(refusedIssue(refused.reason)))),
  );
});

type Deciding = Effect.Effect<Verdict, CoreError, Contacts | Documents | Expenses | Payments>;

/** Decides one pending item whose parent is saved, and writes it when nothing holds it. */
export const makeDecide = (ctx: DecideContext) => {
  const writes = makeWrites(ctx);
  return (item: PlanItem, ordinal: number): Deciding => {
    if (item.row === null)
      return Effect.succeed(held(item.problem ?? unsupported("import.failed")));
    switch (item.kind) {
      case "contact":
        return decideContact(writes, item, item.row, ordinal);
      case "document":
        return decideDocument(writes, item, item.row, ordinal);
      case "expense":
        return decideExpense(writes, item, item.row, ordinal);
      case "payment":
        return decidePayment(writes, item, item.row, ordinal);
    }
  };
};
