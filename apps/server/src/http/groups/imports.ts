/** `imports` group handlers: export-only provider file inspection (dry-run) and execution. */

import {
  type ImportBundle,
  type ImportFileInput,
  type ImportProviderId,
  importExecuteRequirements,
  importInspectRequirements,
  inspectImportFiles,
  previewImportBundle,
} from "@kvitbit/adapters/importers";
import { Api, RequestCaller } from "@kvitbit/api-contract";
import { can, roleCan } from "@kvitbit/core";
import { type Action, type Caller, Contacts, Forbidden } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";
import { rejection } from "../../imports/coordinator";
import type { Input } from "../../imports/journal";
import { type ImportOperations, importService } from "../../imports/service";

const requireInspectCaller = Effect.fn("requireInspectCaller")(function* (
  caller: Caller,
  bundle: ImportBundle,
) {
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

const requireStatusCaller = Effect.fn("requireStatusCaller")(function* (caller: Caller) {
  if (caller._tag !== "Member" || !roleCan(caller.role, "import.run")) {
    return yield* Forbidden.make({ action: "import.run" });
  }
  return caller;
});

/**
 * Checks Core's `"import.run"` gate and every grant the parsed files need before any write.
 * Execution re-parses and re-derives, so a grant narrowed after inspection fails whole.
 */
const authorizeExecute = Effect.fn("imports.authorize")(function* (caller: Caller, payload: Input) {
  const { bundle } = inspectImportFiles(payload);
  if (caller._tag !== "Member" || !can(caller, "import.run")) {
    return yield* Forbidden.make({ action: "import.run" });
  }
  const requested: ReadonlyArray<Action> = [
    "import.run",
    ...importExecuteRequirements({ bundle, include: payload.include }),
  ];
  const grants = EffectArray.dedupe(requested);
  const missing = EffectArray.findFirst(grants, (action) => !can(caller, action));
  if (Option.isSome(missing)) return yield* Forbidden.make({ action: missing.value });
  return { caller, bundle, grants };
});

export const runImportInspect = Effect.fn("imports.runInspect")(function* (
  contacts: Contacts["Service"],
  caller: Caller,
  payload: {
    readonly provider: ImportProviderId;
    readonly files: ReadonlyArray<ImportFileInput>;
  },
) {
  const inspected = inspectImportFiles({
    provider: payload.provider,
    files: payload.files,
  });
  const member = yield* requireInspectCaller(caller, inspected.bundle);
  const preview = yield* previewImportBundle({
    caller: member,
    bundle: inspected.bundle,
  }).pipe(Effect.provideService(Contacts, contacts));
  return {
    detectedFiles: inspected.detectedFiles,
    lossyWarnings: inspected.lossyWarnings,
    preview,
  };
});

export const runImportPrepare = Effect.fn("imports.runPrepare")(function* (
  services: ImportOperations,
  caller: Caller,
  payload: Input,
) {
  const authorized = yield* authorizeExecute(caller, payload);
  return yield* services.prepare(payload, authorized);
});

export const runImportStatus = Effect.fn("imports.runStatus")(function* (
  services: ImportOperations,
  caller: Caller,
  reference: string,
) {
  const member = yield* requireStatusCaller(caller);
  return yield* services.status(member, reference);
});

export const runImportExecute = Effect.fn("imports.runExecute")(function* (
  services: ImportOperations,
  caller: Caller,
  payload: Input,
) {
  const authorized = yield* authorizeExecute(caller, payload).pipe(
    Effect.tapError(rejection({ operation: "imports.execute", provider: payload.provider })),
  );
  return yield* services.execute(payload, authorized);
});

export const ImportsGroupLive = HttpApiBuilder.group(
  Api,
  "imports",
  Effect.fnUntraced(function* (handlers) {
    const services = yield* importService;
    return handlers
      .handle("inspect", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          runImportInspect(services.contacts, caller, payload),
        ).pipe(
          Effect.tapError(rejection({ operation: "imports.inspect", provider: payload.provider })),
        ),
      )
      .handle("prepare", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) => runImportPrepare(services, caller, payload)).pipe(
          Effect.tapError(rejection({ operation: "imports.prepare", provider: payload.provider })),
        ),
      )
      .handle("status", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          runImportStatus(services, caller, payload.reference),
        ).pipe(Effect.tapError(rejection({ operation: "imports.status" }))),
      )
      .handle("execute", ({ payload }) =>
        Effect.flatMap(RequestCaller, (caller) => runImportExecute(services, caller, payload)),
      );
  }),
);
