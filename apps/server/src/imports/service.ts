import {
  executeImportBundle,
  type ImportBundle,
  pendingImportItems,
} from "@kvitbit/adapters/importers";
import { SuppressBusinessAlerts } from "@kvitbit/core";
import {
  type Action,
  Contacts,
  Documents,
  Expenses,
  type MemberCaller,
  Payments,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { coordinate } from "./coordinator";
import { type Input, lookup, prepare } from "./journal";

import { monitorImportLeases } from "./reconciliation";

const rejected = new Set([
  "document.unsupported_type",
  "document.missing_date",
  "document.empty_lines",
]);
interface Authorized {
  readonly caller: MemberCaller;
  readonly bundle: ImportBundle;
  readonly grants: readonly Action[];
}
export interface ImportOperationsDeps {
  readonly sql: SqlClient.SqlClient;
  readonly contacts: Contacts["Service"];
  readonly documents: Documents["Service"];
  readonly payments: Payments["Service"];
  readonly expenses: Expenses["Service"];
}

export const makeImportOperations = ({
  sql,
  contacts,
  documents,
  payments,
  expenses,
}: ImportOperationsDeps) => {
  const execute = Effect.fn("imports.execute")(function* (
    payload: Input,
    { caller, bundle, grants }: Authorized,
  ) {
    const parserRejections = Arr.filter(bundle.warnings, (warning) =>
      rejected.has(warning.code),
    ).length;
    const { value: result, outcome } = yield* coordinate(
      sql,
      caller,
      {
        ...payload,
        parserRejections,
        selection: pendingImportItems(bundle, payload.include),
        warnings: bundle.warnings,
      },
      grants,
      (observe) =>
        executeImportBundle({ caller, bundle, include: payload.include, observe }).pipe(
          Effect.provideService(SuppressBusinessAlerts, true),
          Effect.provideService(Contacts, contacts),
          Effect.provideService(Documents, documents),
          Effect.provideService(Payments, payments),
          Effect.provideService(Expenses, expenses),
        ),
    );
    return {
      outcome,
      provider: result.provider,
      contactsImported: result.contactsImported,
      documentsImported: result.documentsImported,
      paymentsImported: result.paymentsImported,
      expensesImported: result.expensesImported,
      warnings: result.warnings,
    };
  });
  return {
    contacts,
    execute,
    prepare: Effect.fn("imports.prepare")((payload: Input, { caller, grants }: Authorized) =>
      prepare(sql, caller, payload, grants),
    ),
    status: Effect.fn("imports.status")((caller: MemberCaller, reference: string) =>
      lookup(sql, caller, reference),
    ),
  };
};

export type ImportOperations = ReturnType<typeof makeImportOperations>;

export const importService = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* monitorImportLeases(sql);
  const contacts = yield* Contacts;
  const documents = yield* Documents;
  const payments = yield* Payments;
  const expenses = yield* Expenses;
  return makeImportOperations({ sql, contacts, documents, payments, expenses });
});
