/**
 * Grants an import needs, derived from the parsed bundle. Callers check every returned action
 * before the first read or write, so a narrow credential fails whole instead of part-way.
 */

import type { Action } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import type { ImportInclude } from "./types";

/** The parts of an `ImportScopeRequirements` that decide its grants. */
export interface ImportScopeRequirements {
  readonly contacts: ReadonlyArray<unknown>;
  readonly documents: ReadonlyArray<{
    readonly cancelled: boolean;
    readonly payments: ReadonlyArray<unknown>;
  }>;
  readonly expenses: ReadonlyArray<{ readonly payments: ReadonlyArray<unknown> }>;
}

const ALL: ImportInclude = { contacts: true, documents: true, payments: true, expenses: true };

const when = (condition: boolean, actions: ReadonlyArray<Action>) => (condition ? actions : []);

const hasPayments = (bundle: ImportScopeRequirements, include: ImportInclude) =>
  (include.documents && EffectArray.some(bundle.documents, (doc) => doc.payments.length > 0)) ||
  (include.expenses && EffectArray.some(bundle.expenses, (exp) => exp.payments.length > 0));

/** Read actions for every area an inspection previews (IČO matching reads Contacts). */
export const importInspectRequirements = (
  bundle: ImportScopeRequirements,
): ReadonlyArray<Action> => [
  ...when(bundle.contacts.length > 0, ["contact.read"]),
  ...when(bundle.documents.length > 0, ["document.read"]),
  ...when(hasPayments(bundle, ALL), ["payment.read"]),
  ...when(bundle.expenses.length > 0, ["expense.read"]),
];

/**
 * Write actions for every area `executeImportScopeRequirements` touches under `include`. Documents keep
 * their source number through `document.overrideNumber` and may be cancelled after issue.
 */
export const importExecuteRequirements = ({
  bundle,
  include = ALL,
}: {
  readonly bundle: ImportScopeRequirements;
  readonly include?: ImportInclude | undefined;
}): ReadonlyArray<Action> => {
  const documents = include.documents && bundle.documents.length > 0;
  return [
    ...when(include.contacts && bundle.contacts.length > 0, ["contact.write"]),
    ...when(documents, ["document.issue", "document.edit", "document.overrideNumber"]),
    ...when(documents && EffectArray.some(bundle.documents, (doc) => doc.cancelled), [
      "document.cancel",
    ]),
    ...when(include.payments && hasPayments(bundle, include), ["payment.write"]),
    ...when(include.expenses && bundle.expenses.length > 0, ["expense.write"]),
  ];
};
