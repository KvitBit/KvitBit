/** `imports` group handlers: export-only provider file inspection (dry-run) and execution. */

import {
  executeImportBundle,
  type ImportFileInput,
  type ImportInclude,
  type ImportProviderId,
  inspectImportFiles,
  previewImportBundle,
} from "@kvitbit/adapters/importers";
import { Api, RequestCaller } from "@kvitbit/api-contract";
import {
  Contacts,
  Documents,
  Expenses,
  Forbidden,
  Payments,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

const requireAdminOrOwner = Effect.fn("requireAdminOrOwner")(function* () {
  const caller = yield* RequestCaller;
  if (caller._tag !== "Member" || (caller.role !== "owner" && caller.role !== "admin")) {
    return yield* Forbidden.make({ action: "document.edit" });
  }
  return caller;
});

const runInspect = Effect.fn("imports.runInspect")(function* (
  contacts: Contacts["Service"],
  payload: {
    readonly provider: ImportProviderId;
    readonly files: ReadonlyArray<ImportFileInput>;
  },
) {
  const caller = yield* requireAdminOrOwner();
  const inspected = inspectImportFiles({
    provider: payload.provider,
    files: payload.files,
  });
  const preview = yield* previewImportBundle({
    caller,
    bundle: inspected.bundle,
  }).pipe(
    Effect.provideService(Contacts, contacts),
    Effect.mapError(() => Unavailable.make({ dependency: "database" })),
  );
  return {
    detectedFiles: inspected.detectedFiles,
    lossyWarnings: inspected.lossyWarnings,
    preview,
  };
});

const runExecute = Effect.fn("imports.runExecute")(function* (
  services: {
    readonly contacts: Contacts["Service"];
    readonly documents: Documents["Service"];
    readonly payments: Payments["Service"];
    readonly expenses: Expenses["Service"];
  },
  payload: {
    readonly provider: ImportProviderId;
    readonly files: ReadonlyArray<ImportFileInput>;
    readonly include?: ImportInclude;
  },
) {
  const caller = yield* requireAdminOrOwner();
  const inspected = inspectImportFiles({
    provider: payload.provider,
    files: payload.files,
  });
  const execInput =
    payload.include !== undefined
      ? { caller, bundle: inspected.bundle, include: payload.include }
      : { caller, bundle: inspected.bundle };
  const result = yield* executeImportBundle(execInput).pipe(
    Effect.provideService(Contacts, services.contacts),
    Effect.provideService(Documents, services.documents),
    Effect.provideService(Payments, services.payments),
    Effect.provideService(Expenses, services.expenses),
    Effect.mapError(() => Unavailable.make({ dependency: "database" })),
  );
  return {
    provider: result.provider,
    contactsImported: result.contactsImported,
    documentsImported: result.documentsImported,
    paymentsImported: result.paymentsImported,
    expensesImported: result.expensesImported,
    warnings: result.warnings,
  };
});

export const ImportsGroupLive = HttpApiBuilder.group(
  Api,
  "imports",
  Effect.fnUntraced(function* (handlers) {
    const services = {
      contacts: yield* Contacts,
      documents: yield* Documents,
      payments: yield* Payments,
      expenses: yield* Expenses,
    };

    return handlers
      .handle("inspect", ({ payload }) => runInspect(services.contacts, payload))
      .handle("execute", ({ payload }) => runExecute(services, payload));
  }),
);
