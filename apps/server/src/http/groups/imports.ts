/** `imports` group handlers: export-only provider file inspection (dry-run) and execution. */

import {
  executeImportBundle,
  type ImportBundle,
  type ImportFileInput,
  type ImportInclude,
  type ImportProviderId,
  importExecuteRequirements,
  importInspectRequirements,
  inspectImportFiles,
  previewImportBundle,
} from "@kvitbit/adapters/importers";
import { Api, RequestCaller } from "@kvitbit/api-contract";
import { can, roleCan } from "@kvitbit/core";
import {
  type Action,
  Contacts,
  Documents,
  Expenses,
  Forbidden,
  Payments,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";

const requireInspectCaller = Effect.fn("requireInspectCaller")(function* (bundle: ImportBundle) {
  const caller = yield* RequestCaller;
  if (caller._tag !== "Member" || !roleCan(caller.role, "import.run")) {
    return yield* Forbidden.make({ action: "import.run" });
  }
  const missing = EffectArray.findFirst(
    importInspectRequirements(bundle),
    (action) => !can(caller, action),
  );
  if (Option.isSome(missing)) return yield* Forbidden.make({ action: missing.value });
  return caller;
});

/**
 * Checks Core's `"import.run"` gate and every grant the parsed files need before any write.
 * Execution re-parses and re-derives, so a grant narrowed after inspection fails whole.
 */
const requireExecuteCaller = Effect.fn("requireExecuteCaller")(function* (
  bundle: ImportBundle,
  include: ImportInclude | undefined,
) {
  const caller = yield* RequestCaller;
  if (caller._tag !== "Member" || !can(caller, "import.run")) {
    return yield* Forbidden.make({ action: "import.run" });
  }
  const requirements: ReadonlyArray<Action> = importExecuteRequirements({ bundle, include });
  const missing = EffectArray.findFirst(requirements, (action) => !can(caller, action));
  if (Option.isSome(missing)) return yield* Forbidden.make({ action: missing.value });
  return caller;
});

const runInspect = Effect.fn("imports.runInspect")(function* (
  contacts: Contacts["Service"],
  payload: {
    readonly provider: ImportProviderId;
    readonly files: ReadonlyArray<ImportFileInput>;
  },
) {
  const inspected = inspectImportFiles({
    provider: payload.provider,
    files: payload.files,
  });
  const caller = yield* requireInspectCaller(inspected.bundle);
  const preview = yield* previewImportBundle({
    caller,
    bundle: inspected.bundle,
  }).pipe(
    Effect.provideService(Contacts, contacts),
    Effect.catchTag("SchemaError", () => Unavailable.make({ dependency: "database" })),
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
  const inspected = inspectImportFiles({
    provider: payload.provider,
    files: payload.files,
  });
  const caller = yield* requireExecuteCaller(inspected.bundle, payload.include);
  const execInput =
    payload.include !== undefined
      ? { caller, bundle: inspected.bundle, include: payload.include }
      : { caller, bundle: inspected.bundle };
  const result = yield* executeImportBundle(execInput).pipe(
    Effect.provideService(Contacts, services.contacts),
    Effect.provideService(Documents, services.documents),
    Effect.provideService(Payments, services.payments),
    Effect.provideService(Expenses, services.expenses),
    Effect.catchTag("SchemaError", () => Unavailable.make({ dependency: "database" })),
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
