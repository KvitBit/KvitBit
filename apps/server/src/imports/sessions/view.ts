/**
 * What the member sees of a session. Comparisons and payment splits are read from the current
 * records each time, so nothing shown here is older than the decision it leads to (rule I4).
 */
import type { ImportPlan, PlanItem } from "@kvitbit/adapters/importers";
import type {
  ImportComparedDocument,
  ImportIssue,
  ImportSessionSummary,
  ImportSessionView,
} from "@kvitbit/api-contract";
import { can } from "@kvitbit/core";
import type {
  Contacts,
  CoreError,
  Documents,
  DocumentView,
  Expenses,
  MemberCaller,
  Money,
  Payments,
  PaymentView,
} from "@kvitbit/domain/contract";
import {
  type DocumentDifference,
  documentDifferences,
  isSimilarDocument,
  overpayment,
} from "@kvitbit/domain/engines";
import type { SecretBox } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Struct from "effect/Struct";
import { openPayments } from "./decide";
import {
  blockerOf,
  documentId,
  type ItemRow,
  isClosed,
  type SessionRow,
  type StoredIssue,
} from "./model";
import {
  contactId,
  expenseId,
  makeRecords,
  type PaymentTarget,
  type PlannedPayment,
  paymentAmount,
  type Records,
  split,
} from "./records";
import { openFiles, planOf } from "./sources";
import { denied, type FileRow, type SessionStore } from "./store";

type View = ImportSessionView;
type ViewServices = Contacts | Documents | Expenses | Payments | SecretBox;
type Summary = typeof ImportSessionSummary.Type;
type Compared = typeof ImportComparedDocument.Type;
type Label = View["notAdded"][number]["item"];
type Held = { readonly item: Label; readonly dependents: ReadonlyArray<Label> };

const NO_LABEL = { number: null, name: null, total: null, date: null } as const;
export const labelOf = (item: Pick<ItemRow, "key" | "kind" | "label">): Label => ({
  key: item.key,
  kind: item.kind,
  ...(item.label ?? NO_LABEL),
});

const plain = (value: BigDecimal.BigDecimal): string =>
  value.pipe(BigDecimal.normalize, BigDecimal.format);

const compared = (view: DocumentView, saved: { id: Compared["id"]; number: string }): Compared => ({
  id: saved.id,
  number: saved.number,
  customer: view.contact.name,
  issuedOn: view.dates.issuedOn,
  dueOn: view.dates.dueOn,
  total: view.totals.gross,
  vat: view.totals.vat,
  lines: Arr.map(view.lines, (line) => ({
    description: line.description,
    quantity: line.quantity === null ? null : plain(line.quantity),
    unitPrice: plain(line.unitPrice),
    ratePercent: plain(line.ratePercent),
  })),
});

const comparedSaved = (view: DocumentView): Compared =>
  compared(view, { id: view.id, number: view.number ?? "" });

/** Everything an issue is shown and decided from. */
export interface SessionState {
  readonly caller: MemberCaller;
  readonly session: SessionRow;
  readonly items: ReadonlyMap<string, ItemRow>;
  readonly plan: ImportPlan;
  readonly records: Records;
}

/** Opens the files and rebuilds the plan. Only for a session that is still open. */
export const loadState = Effect.fn("ImportSessions.load")(function* (
  store: SessionStore,
  session: SessionRow,
  caller: MemberCaller,
) {
  const items = yield* store.items(session.id);
  const files = yield* store.files(session.id);
  const sources = yield* openFiles(session, files);
  const plan = planOf({ session, files: sources, items });
  const state: SessionState = {
    caller,
    session,
    items,
    plan,
    records: makeRecords({ store, caller, session }),
  };
  return { state, files, sources };
});

export const planItem = ({
  state,
  key,
}: {
  readonly state: SessionState;
  readonly key: string;
}): PlanItem | null =>
  Option.getOrNull(Arr.findFirst(state.plan.items, (item) => item.key === key));

const subtractMoney = (from: Money, amount: Money): Money => {
  if (from.currency !== amount.currency) return from;
  const left = from.amount.pipe(BigDecimal.subtract(amount.amount), BigDecimal.normalize);
  return {
    amount: BigDecimal.isNegative(left) ? BigDecimal.fromBigInt(0n) : left,
    currency: from.currency,
  };
};

const importedPayment = ({ row }: PlannedPayment) => ({
  id: null,
  amount: paymentAmount(row),
  paidOn: row.paidOn,
  note: row.note ?? null,
});

const existingPayment = (payment: PaymentView) =>
  Struct.pick(payment, ["id", "amount", "paidOn", "note"]);

/** How `key`'s payments split against `existing` (rule I4). */
export const splitFor = Effect.fn("ImportSessions.splitFor")(function* (
  state: SessionState,
  key: string,
  existing: DocumentView,
) {
  const target = yield* state.records.documentPayments(existing, state.items);
  const payments = openPayments({ parent: key, plan: state.plan.items, items: state.items });
  return { payments, ...split({ payments, target }) };
});

const conflictIssue = Effect.fn("ImportSessions.conflictIssue")(function* (
  state: SessionState,
  held: Held,
  issue: Extract<StoredIssue, { _tag: "NumberTaken" | "PossibleDuplicate" }>,
) {
  const item = planItem({ state, key: held.item.key });
  const row = state.items.get(held.item.key);
  if (item?.kind !== "document" || item.row === null || row === undefined) return null;
  const customer = yield* customerOf(state, item.parent, item.row.contactExternalId);
  if (customer === null) return null;
  const view = yield* state.records.preview(item.row, contactId(customer));
  const current = yield* state.records.get(documentId(issue.existing));
  const imported = compared(view, { id: null, number: item.row.number });
  const existing = comparedSaved(current);
  const { payments, matches, outstandingAfter } = yield* splitFor(state, item.key, current);
  const differences: ReadonlyArray<DocumentDifference> = documentDifferences({
    imported,
    existing,
  });
  return {
    _tag: issue._tag,
    ...held,
    imported,
    existing,
    differences,
    payments: Arr.map(Arr.zip(payments, matches), ([payment, match]) => ({
      key: payment.key,
      payment: importedPayment(payment),
      effect: match.effect,
    })),
    outstandingAfter,
    canEditNumber: issue._tag === "PossibleDuplicate" || !issue.locked,
  } satisfies ImportIssue;
});

/** The saved contact a document names, in this session or from an earlier import. */
export const customerOf = Effect.fn("ImportSessions.customerOf")(function* (
  state: SessionState,
  parent: string | null,
  externalId: string,
) {
  if (parent !== null) return state.items.get(parent)?.recordId ?? null;
  const proof = yield* state.records.proof(state.records.contactKey(externalId));
  return proof?.record ?? null;
});

const savedNumberIssue = Effect.fn("ImportSessions.savedNumberIssue")(function* (
  state: SessionState,
  held: Held,
  issue: Extract<StoredIssue, { _tag: "SavedWithDifferentNumber" }>,
) {
  const item = planItem({ state, key: held.item.key });
  const record = state.items.get(held.item.key)?.recordId ?? null;
  if (item?.kind !== "document" || item.row === null || record === null) return null;
  const saved = yield* state.records.get(documentId(record));
  const holder = issue.holder === null ? null : yield* state.records.get(documentId(issue.holder));
  return {
    _tag: "SavedWithDifferentNumber",
    ...held,
    saved: comparedSaved(saved),
    holder: holder === null ? null : comparedSaved(holder),
    sourceNumber: item.row.number,
    possibleDuplicate:
      holder !== null &&
      isSimilarDocument({ imported: similarityOf(saved), existing: similarityOf(holder) }),
    canEditNumber:
      can(state.caller, "document.overrideNumber") && saved.status === "issued" && !saved.locked,
  } satisfies ImportIssue;
});

const similarityOf = (view: DocumentView) => ({
  customer: view.contact.contactId,
  issuedOn: view.dates.issuedOn,
  total: view.totals.gross,
});

/** The document and amounts behind a payment that needs a decision. */
export const paymentFacts = Effect.fn("ImportSessions.paymentFacts")(function* (
  state: SessionState,
  key: string,
) {
  const item = planItem({ state, key });
  const parent = item?.parent === null || item === null ? undefined : state.items.get(item.parent);
  if (item?.kind !== "payment" || item.row === null || parent === undefined) return null;
  if (parent.kind !== "document" || parent.recordId === null) return null;
  const document = yield* state.records.get(documentId(parent.recordId));
  const target: PaymentTarget = yield* state.records.documentPayments(document, state.items);
  const amount = paymentAmount(item.row);
  return {
    payment: { key, row: item.row },
    document,
    target,
    amount,
    overpaysBy: overpayment({ amount, outstanding: target.outstanding }),
  };
});

const paymentIssue = Effect.fn("ImportSessions.paymentIssue")(function* (
  state: SessionState,
  held: Held,
  issue: Extract<StoredIssue, { _tag: "AmbiguousPayment" }>,
) {
  const facts = yield* paymentFacts(state, held.item.key);
  if (facts === null) return null;
  const { document, target, amount } = facts;
  const existing = Arr.findFirst(target.existing, ({ id }) => id === issue.existing);
  return {
    _tag: "AmbiguousPayment",
    ...held,
    document: {
      id: document.id,
      number: document.number ?? "",
      customer: document.contact.name,
      total: document.totals.gross,
      outstanding: target.outstanding,
    },
    imported: importedPayment(facts.payment),
    existing: existing.pipe(Option.map(existingPayment), Option.getOrNull),
    outstandingIfSeparate: subtractMoney(target.outstanding, amount),
    overpaysBy: facts.overpaysBy,
  } satisfies ImportIssue;
});

const sourceValueOf = (
  state: SessionState,
  key: string,
  field: Extract<StoredIssue, { _tag: "InvalidField" }>["field"],
): string | null => planItem({ state, key })?.source[field] ?? null;

const fieldIssue = (
  state: SessionState,
  held: Held,
  issue: Extract<StoredIssue, { _tag: "InvalidField" }>,
): ImportIssue => {
  const sourceValue = sourceValueOf(state, held.item.key, issue.field);
  return {
    _tag: "InvalidField",
    ...held,
    field: issue.field,
    sourceValue,
    reason: issue.reason,
    sameProblem: Arr.flatMap(Arr.fromIterable(state.items.values()), (other) =>
      other.key !== held.item.key &&
      other.issue?._tag === "InvalidField" &&
      other.issue.field === issue.field &&
      sourceValueOf(state, other.key, issue.field) === sourceValue
        ? [labelOf(other)]
        : [],
    ),
  };
};

const unsupportedIssue = (state: SessionState, held: Held, reason: string): ImportIssue => ({
  _tag: "Unsupported",
  ...held,
  reason,
  fileId: state.items.get(held.item.key)?.fileId ?? null,
});

const issueOf = Effect.fn("ImportSessions.issue")(
  function* (state: SessionState, held: Held, issue: StoredIssue) {
    switch (issue._tag) {
      case "NumberTaken":
      case "PossibleDuplicate":
        return yield* conflictIssue(state, held, issue);
      case "SavedWithDifferentNumber":
        return yield* savedNumberIssue(state, held, issue);
      case "AmbiguousPayment":
        return yield* paymentIssue(state, held, issue);
      case "InvalidField":
        return fieldIssue(state, held, issue);
      case "Unsupported":
        return unsupportedIssue(state, held, issue.reason);
    }
  },
  // The compared record can be gone, or the row no longer valid, since the item was held.
  Effect.catchTags({ NotFound: () => Effect.succeed(null), Invalid: () => Effect.succeed(null) }),
  // One comparison that needs a rate must not hide the other issues or a decision already saved.
  (reading, state, held) =>
    Effect.catchTag(reading, "Unavailable", (error) =>
      error.dependency === "exchange_rates"
        ? Effect.succeed(unsupportedIssue(state, held, "import.rates_unavailable"))
        : Effect.fail(error),
    ),
);

/** Reads for one issue; the store has its own limit on connections. */
const ISSUE_CONCURRENCY = 6;

const openIssues = Effect.fn("ImportSessions.issues")(function* (
  state: SessionState,
  files: ReadonlyArray<FileRow>,
) {
  const items = Arr.fromIterable(state.items.values());
  const dependents = new Map<string, Array<Label>>();
  for (const item of items) {
    if (item.outcome !== "held" || item.issue !== null) continue;
    const blocker = blockerOf({ item, items: state.items });
    if (blocker === null) continue;
    const list = dependents.get(blocker.key) ?? [];
    list.push(labelOf(item));
    dependents.set(blocker.key, list);
  }
  const heldIssues = yield* Effect.forEach(
    Arr.filter(items, ({ issue }) => issue !== null),
    (item) => {
      const held = { item: labelOf(item), dependents: dependents.get(item.key) ?? [] };
      return item.issue === null
        ? Effect.succeed(null)
        : Effect.map(
            issueOf(state, held, item.issue),
            (issue) => issue ?? unsupportedIssue(state, held, "import.failed"),
          );
    },
    { concurrency: ISSUE_CONCURRENCY },
  );
  const broken = Arr.flatMap(
    files,
    (file): ReadonlyArray<ImportIssue> =>
      file.problem === null
        ? []
        : [
            {
              _tag: "UnreadableFile",
              fileId: file.id,
              fileName: file.name,
              reason: file.problem,
              contents: file.contents,
            },
          ],
  );
  return [...broken, ...Arr.filter(heldIssues, (issue) => issue !== null)];
});

const KINDS = ["contact", "document", "expense", "payment"] as const;

const countKind = (
  items: ReadonlyArray<ItemRow>,
  kind: (typeof KINDS)[number],
): View["counts"]["contact"] => {
  const own = Arr.filter(items, (item) => item.kind === kind);
  const count = (...outcomes: ReadonlyArray<ItemRow["outcome"]>) =>
    Arr.filter(own, ({ outcome }) => Arr.contains(outcomes, outcome)).length;
  return {
    total: own.length,
    added: count("added"),
    matched: count("matched"),
    alreadyRecorded: count("already_recorded"),
    skipped: count("skipped"),
    held: count("held"),
    waiting: count("pending", "saving"),
    notImported: count("not_imported"),
  };
};

type NotAdded = View["notAdded"][number];

/** Where an item's record is; a payment leads to the document or expense it belongs to. */
const recordOf = (item: ItemRow, items: ReadonlyMap<string, ItemRow>): NotAdded["record"] => {
  const target = item.kind === "payment" ? items.get(item.parent ?? "") : item;
  const id = target?.recordId ?? null;
  if (target === undefined || id === null) return null;
  if (target.kind === "contact") return { contact: contactId(id) };
  return target.kind === "expense" ? { expense: expenseId(id) } : { document: documentId(id) };
};

const isNotAdded = (outcome: ItemRow["outcome"]): outcome is NotAdded["outcome"] =>
  outcome === "matched" ||
  outcome === "already_recorded" ||
  outcome === "skipped" ||
  outcome === "not_imported";

const checkingOf = (session: SessionRow, items: ReadonlyMap<string, ItemRow>): View["checking"] => {
  if (session.state !== "checking" || session.checkedAt === null) return null;
  const saving = Arr.findFirst(items.values(), ({ outcome }) => outcome === "saving");
  if (Option.isNone(saving)) return null;
  const item = saving.value;
  const parent = item.parent === null ? undefined : items.get(item.parent);
  return {
    item: labelOf(item),
    document:
      item.kind === "payment" && parent?.kind === "document" && parent.recordId !== null
        ? documentId(parent.recordId)
        : null,
    checkedAt: session.checkedAt,
  };
};

export const summaryOf = ({
  session,
  counts,
}: {
  readonly session: SessionRow;
  readonly counts: { readonly total: number; readonly settled: number; readonly issues: number };
}): Summary => ({
  id: session.id,
  provider: session.provider,
  state: session.state,
  revision: session.revision,
  startedAt: session.createdAt,
  lastActiveAt: session.activeAt,
  openUntil: session.state === "review" || session.state === "paused" ? session.openUntil : null,
  closedAt: session.closedAt,
  ...Struct.pick(counts, ["total", "settled", "issues"]),
});

const countsOf = (items: ReadonlyArray<ItemRow>): View["counts"] => ({
  contact: countKind(items, "contact"),
  document: countKind(items, "document"),
  expense: countKind(items, "expense"),
  payment: countKind(items, "payment"),
});

const filesOf = (files: ReadonlyArray<FileRow>, items: ReadonlyArray<ItemRow>): View["files"] =>
  Arr.map(files, (file) => ({
    id: file.id,
    name: file.name,
    status: file.problem === null ? "ok" : "needs_replacement",
    contents: file.contents,
    items: Arr.filter(items, ({ fileId }) => fileId === file.id).length,
  }));

const notAddedOf = (items: ReadonlyMap<string, ItemRow>): View["notAdded"] =>
  Arr.flatMap(
    Arr.fromIterable(items.values()),
    (item): ReadonlyArray<NotAdded> =>
      isNotAdded(item.outcome)
        ? [{ item: labelOf(item), outcome: item.outcome, record: recordOf(item, items) }]
        : [],
  );

/** Builds the view. Issues need the permissions of the import, so a paused one shows none. */
export const viewOf = Effect.fn("ImportSessions.view")(function* (
  store: SessionStore,
  session: SessionRow,
  caller: MemberCaller,
): Effect.fn.Return<View, CoreError, ViewServices> {
  const summaries = yield* store.summaries([session.id]);
  const summary = summaries.get(session.id);
  if (summary === undefined) return yield* denied();
  const hidden = isClosed(session.state) || session.state === "paused";
  const loaded = hidden ? null : yield* loadState(store, session, caller);
  const items = loaded?.state.items ?? (yield* store.items(session.id));
  const files = loaded?.files ?? (yield* store.files(session.id));
  // The worker closed the session after it was read, and its files went with it.
  if (loaded !== null && files.length === 0) {
    const closed = yield* store.own(caller, session.id);
    return yield* Effect.suspend(() => viewOf(store, closed, caller));
  }
  const all = Arr.fromIterable(items.values());
  return {
    ...summaryOf({ session, counts: summary }),
    counts: countsOf(all),
    open: loaded === null ? [] : yield* openIssues(loaded.state, files),
    checking: checkingOf(session, items),
    files: filesOf(files, all),
    notAdded: notAddedOf(items),
    reference: session.id,
  } satisfies View;
});
