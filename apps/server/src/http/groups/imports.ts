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
import { can } from "@kvitbit/core";
import { type Action, Contacts, Forbidden } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Option from "effect/Option";
import { rejection } from "../../imports/coordinator";
import type { Input } from "../../imports/journal";
import { importService } from "../../imports/service";

const requireAdminOrOwner = Effect.fn("requireAdminOrOwner")(function* () {
  const caller = yield* RequestCaller;
  if (caller._tag !== "Member" || (caller.role !== "owner" && caller.role !== "admin")) {
    return yield* Forbidden.make({ action: "document.edit" });
  }
  return caller;
});

/**
 * Checks every grant the parsed files need before any read or write. Execution re-parses and
 * re-derives, so a grant narrowed after inspection fails here instead of part-way.
 */
const requireImportGrants = Effect.fn("requireImportGrants")(function* (
  requirements: (bundle: ImportBundle) => ReadonlyArray<Action>,
  bundle: ImportBundle,
) {
  const caller = yield* requireAdminOrOwner();
  const missing = EffectArray.findFirst(requirements(bundle), (action) => !can(caller, action));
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
  const caller = yield* requireImportGrants(importInspectRequirements, inspected.bundle);
  const preview = yield* previewImportBundle({
    caller,
    bundle: inspected.bundle,
  }).pipe(Effect.provideService(Contacts, contacts));
  return {
    detectedFiles: inspected.detectedFiles,
    lossyWarnings: inspected.lossyWarnings,
    preview,
  };
});

const authorize = Effect.fn("imports.authorize")(function* (payload: Input) {
  const { bundle } = inspectImportFiles(payload);
  const grants = importExecuteRequirements({ bundle, include: payload.include });
  const caller = yield* requireImportGrants(() => grants, bundle);
  return { caller, bundle, grants };
});

export const ImportsGroupLive = HttpApiBuilder.group(
  Api,
  "imports",
  Effect.fnUntraced(function* (handlers) {
    const services = yield* importService;
    return handlers
      .handle("inspect", ({ payload }) =>
        runInspect(services.contacts, payload).pipe(
          Effect.tapError(rejection({ operation: "imports.inspect", provider: payload.provider })),
        ),
      )
      .handle("prepare", ({ payload }) =>
        Effect.flatMap(authorize(payload), (authorized) =>
          services.prepare(payload, authorized),
        ).pipe(
          Effect.tapError(rejection({ operation: "imports.prepare", provider: payload.provider })),
        ),
      )
      .handle("status", ({ payload }) =>
        Effect.flatMap(requireAdminOrOwner(), (caller) =>
          services.status(caller, payload.reference),
        ).pipe(Effect.tapError(rejection({ operation: "imports.status" }))),
      )
      .handle("execute", ({ payload }) =>
        Effect.flatMap(
          authorize(payload).pipe(
            Effect.tapError(
              rejection({ operation: "imports.execute", provider: payload.provider }),
            ),
          ),
          (authorized) => services.execute(payload, authorized),
        ),
      );
  }),
);
