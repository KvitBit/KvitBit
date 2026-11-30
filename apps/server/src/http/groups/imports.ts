/** `imports` group handlers: export-only provider file inspection (dry-run) and execution. */

import {
  executeImportBundle,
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

export const ImportsGroupLive = HttpApiBuilder.group(
  Api,
  "imports",
  Effect.fnUntraced(function* (handlers) {
    const contacts = yield* Contacts;
    const documents = yield* Documents;
    const payments = yield* Payments;
    const expenses = yield* Expenses;

    return handlers
      .handle(
        "inspect",
        Effect.fn("imports.inspect")(function* ({ payload }) {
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
        }),
      )
      .handle(
        "execute",
        Effect.fn("imports.execute")(function* ({ payload }) {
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
            Effect.provideService(Contacts, contacts),
            Effect.provideService(Documents, documents),
            Effect.provideService(Payments, payments),
            Effect.provideService(Expenses, expenses),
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
        }),
      );
  }),
);
