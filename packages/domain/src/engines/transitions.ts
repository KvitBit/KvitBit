/**
 * The Document state machine (core-ports 4.4 lifecycle; rules D2, D3a, D5, D6, D13): one table
 * of lifecycle state x action, shared by core Documents methods and UI action predicates.
 *
 * The table covers what the state alone decides. Rules that depend on the document's kind,
 * payments or links are the named guards below it (`paymentsBlockCancel`, `hasFinalInvoice`,
 * `hasDependents`, `canPerformDocumentAction`).
 */

import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import { Conflict, type ConflictReason } from "../errors";
import type { DocumentRelation } from "../modules/documents";
import type { DocumentKind, DocumentStatus } from "../vocabulary";

/** `issued` split by the Document Lock; a cancelled document is always locked (D5). */
export type LifecycleState = "draft" | "issued" | "locked" | "cancelled";

export type LifecycleAction =
  | "edit"
  | "discard"
  | "issue"
  | "lock"
  | "unlock"
  | "cancel"
  | "correct"
  | "finalInvoice"
  | "send"
  | "share"
  | "recordPayment";

export const LIFECYCLE_STATES: ReadonlyArray<LifecycleState> = [
  "draft",
  "issued",
  "locked",
  "cancelled",
];

export const LIFECYCLE_ACTIONS: ReadonlyArray<LifecycleAction> = [
  "edit",
  "discard",
  "issue",
  "lock",
  "unlock",
  "cancel",
  "correct",
  "finalInvoice",
  "send",
  "share",
  "recordPayment",
];

/**
 * `ok`: the action runs. `noop`: already in the target state; the method returns the current
 * view without a write or an audit entry (lock is idempotent, D5). Otherwise the Conflict reason.
 */
export type TransitionOutcome =
  | "ok"
  | "noop"
  | Extract<ConflictReason, "illegal_transition" | "document_locked">;

/** Structural view of a document's lifecycle state fields. */
export interface DocumentLifecycleSubject {
  readonly status: DocumentStatus;
  readonly locked: boolean;
}

/** Structural view of a document relation link. */
export interface DocumentLinkRef {
  readonly relation: DocumentRelation;
}

/** Structural view of a document carrying relation links. */
export interface DocumentLinksSubject {
  readonly links: ReadonlyArray<DocumentLinkRef>;
}

/** Structural view of a document carrying a recorded payment count. */
export interface DocumentPaymentsSubject {
  readonly payments: number;
}

/** Structural view of a document checked for downstream dependents (rule D3a). */
export interface DocumentDependentsSubject extends DocumentLinksSubject, DocumentPaymentsSubject {
  readonly kind: DocumentKind;
}

/** Input shape for UI/command action eligibility checks (tolerates unloaded null fields). */
export interface DocumentActionSubject {
  readonly status: DocumentStatus | null;
  readonly kind?: DocumentKind | null;
  readonly locked: boolean;
  /** True when nothing is left to pay (`settlement` is paid or overpaid). */
  readonly settled?: boolean;
}

const ILLEGAL = "illegal_transition" as const;
const LOCKED = "document_locked" as const;

export const TRANSITIONS: Readonly<
  Record<LifecycleState, Readonly<Record<LifecycleAction, TransitionOutcome>>>
> = {
  // D13: send, share, lock, cancel, correct and issueFinalInvoice need an issued document.
  draft: {
    edit: "ok",
    discard: "ok",
    issue: "ok",
    lock: ILLEGAL,
    unlock: ILLEGAL,
    cancel: ILLEGAL,
    correct: ILLEGAL,
    finalInvoice: ILLEGAL,
    send: ILLEGAL,
    share: ILLEGAL,
    recordPayment: ILLEGAL,
  },
  // D2: no hard delete after issue; issuing twice never allocates a second number.
  issued: {
    edit: "ok",
    discard: ILLEGAL,
    issue: ILLEGAL,
    lock: "ok",
    unlock: "noop",
    cancel: "ok",
    correct: "ok",
    finalInvoice: "ok",
    send: "ok",
    share: "ok",
    recordPayment: "ok",
  },
  // D5: edit, cancel and correct fail on a locked document; payments, sending, sharing work.
  locked: {
    edit: LOCKED,
    discard: ILLEGAL,
    issue: ILLEGAL,
    lock: "noop",
    unlock: "ok",
    cancel: LOCKED,
    correct: LOCKED,
    finalInvoice: "ok",
    send: "ok",
    share: "ok",
    recordPayment: "ok",
  },
  // D3a: a cancelled document accepts no edits; it is always locked (D5), so lock is a no-op.
  cancelled: {
    edit: ILLEGAL,
    discard: ILLEGAL,
    issue: ILLEGAL,
    lock: "noop",
    unlock: ILLEGAL,
    cancel: ILLEGAL,
    correct: ILLEGAL,
    finalInvoice: ILLEGAL,
    send: ILLEGAL,
    share: ILLEGAL,
    recordPayment: ILLEGAL,
  },
};

export const stateOf = (row: DocumentLifecycleSubject): LifecycleState => {
  if (row.status !== "issued") return row.status;
  return row.locked ? "locked" : "issued";
};

export const outcomeOf: {
  (action: LifecycleAction): (row: DocumentLifecycleSubject) => TransitionOutcome;
  (row: DocumentLifecycleSubject, action: LifecycleAction): TransitionOutcome;
} = Fn.dual(
  2,
  (row: DocumentLifecycleSubject, action: LifecycleAction): TransitionOutcome =>
    TRANSITIONS[stateOf(row)][action],
);

/**
 * Checks `action` against the table: succeeds with `ok` or `noop`, fails with the Conflict
 * (no `detail`) otherwise.
 */
export const guard: {
  (
    action: LifecycleAction,
  ): (row: DocumentLifecycleSubject) => Effect.Effect<"ok" | "noop", Conflict>;
  (row: DocumentLifecycleSubject, action: LifecycleAction): Effect.Effect<"ok" | "noop", Conflict>;
} = Fn.dual(
  2,
  (
    row: DocumentLifecycleSubject,
    action: LifecycleAction,
  ): Effect.Effect<"ok" | "noop", Conflict> => {
    const outcome = outcomeOf(row, action);
    return outcome === "ok" || outcome === "noop"
      ? Effect.succeed(outcome)
      : Effect.fail(Conflict.make({ reason: outcome }));
  },
);

/** The document has a Final Invoice (rule D8 link on the Proforma). */
export const hasFinalInvoice = (row: DocumentLinksSubject): boolean =>
  EffectArray.some(row.links, (l) => l.relation === "final_invoice_for");

/** D6: a document with recorded payments cannot be cancelled until they are removed. */
export const paymentsBlockCancel = (row: DocumentPaymentsSubject): boolean => row.payments > 0;

/**
 * D3a: another document depends on this one's lines, currency and tax point: a Proforma with
 * payments (its Payment Tax Documents follow them) or a Final Invoice; an Invoice or Payment
 * Tax Document with a Credit Note.
 */
export const hasDependents = (row: DocumentDependentsSubject): boolean =>
  (row.kind === "proforma" && row.payments > 0) ||
  EffectArray.some(
    row.links,
    (l) => l.relation === "corrected_by" || l.relation === "final_invoice_for",
  );

/**
 * Shared UI/command eligibility helper: true when `action` has outcome `"ok"` (not `"noop"` or
 * Conflict) and satisfies the action's document-kind and settlement rules.
 */
export const canPerformDocumentAction: {
  (action: LifecycleAction): (subject: DocumentActionSubject) => boolean;
  (subject: DocumentActionSubject, action: LifecycleAction): boolean;
} = Fn.dual(2, (subject: DocumentActionSubject, action: LifecycleAction): boolean => {
  if (subject.status === null) return false;
  if (outcomeOf({ status: subject.status, locked: subject.locked }, action) !== "ok") return false;
  switch (action) {
    case "recordPayment":
      return (
        subject.settled !== true && (subject.kind === "invoice" || subject.kind === "proforma")
      );
    case "correct":
      return subject.kind === "invoice" || subject.kind === "payment_tax_document";
    case "finalInvoice":
      return subject.kind === "proforma";
    default:
      return true;
  }
});
