/** Turns core refusals into the issue an item is held for. */
import type { PlanItem, SourceField } from "@kvitbit/adapters/importers";
import type { Invalid } from "@kvitbit/domain/contract";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import { type ItemPatch, isEditable, type StoredIssue } from "./model";

export const unsupported = (reason: string): StoredIssue => ({ _tag: "Unsupported", reason });

const FIELD_OF_PATH: Readonly<Record<string, SourceField>> = {
  number: "number",
  supplierDocumentNumber: "number",
  issuedOn: "issuedOn",
  due: "dueOn",
  dueOn: "dueOn",
  taxableSupplyOn: "taxableSupplyOn",
  paidOn: "paidOn",
  amount: "amount",
  total: "total",
  name: "name",
  ico: "ico",
  dic: "dic",
};

/** Another amount would not help a payment in a currency its document does not use. */
const NOT_A_FIELD = "payment.currency_mismatch";

/** The field to correct, or an item that can only be skipped when no field explains it. */
export const invalidIssue = ({
  kind,
  error,
}: {
  readonly kind: PlanItem["kind"];
  readonly error: Invalid;
}): StoredIssue => {
  const [{ path, code }] = error.issues;
  const field = Option.getOrNull(Rec.get(FIELD_OF_PATH, String(path[0] ?? "")));
  return field === null || code === NOT_A_FIELD || !isEditable({ kind, field })
    ? unsupported(code)
    : { _tag: "InvalidField", field, reason: code };
};

/** What the worker decided about one item. */
export type Verdict =
  | {
      readonly _tag: "Saved";
      readonly outcome: "added" | "matched" | "already_recorded";
      readonly record: string;
      readonly alias: string | null;
    }
  | {
      readonly _tag: "Held";
      readonly issue: StoredIssue;
      /** A record an earlier import saved, which the person now has to accept or renumber. */
      readonly record: string | null;
    };

export const held = (issue: StoredIssue): Verdict => ({ _tag: "Held", issue, record: null });
export const matched = (record: string): Verdict => ({
  _tag: "Saved",
  outcome: "matched",
  record,
  alias: null,
});

/** No write is in flight any more. */
export const IDLE = { attempt: null, operation: null, identity: null } as const;

/** The person left the item out; nothing about it is saved. */
export const SKIPPED: ItemPatch = {
  ...IDLE,
  outcome: "skipped",
  issue: null,
  decision: null,
  recordId: null,
};

export const patchOf = (verdict: Verdict): ItemPatch =>
  verdict._tag === "Saved"
    ? {
        ...IDLE,
        outcome: verdict.outcome,
        recordId: verdict.record,
        aliasId: verdict.alias,
        issue: null,
        decision: null,
        // The record now carries the name, so the session keeps no copy of it.
        ...(verdict.outcome === "added" && { label: null }),
      }
    : {
        ...IDLE,
        outcome: "held",
        recordId: verdict.record,
        issue: verdict.issue,
        decision: null,
      };
