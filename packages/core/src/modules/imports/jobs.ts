/**
 * `ImportSessionJobs`: starts the worker for an import session (ADR 0019). Integration binds it to
 * `ImportSessionWorkflow` keyed `sessionId:wake`. A lost start is recovered when the member opens
 * the session and by the daily safety net. `ImportSessionJobsMemory` records the starts.
 */
import type { WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/** One requested run of a session's worker. */
export interface ImportSessionWake {
  readonly workspaceId: WorkspaceId;
  readonly sessionId: string;
  readonly wake: number;
}

export class ImportSessionJobs extends Context.Service<
  ImportSessionJobs,
  { readonly start: (wake: ImportSessionWake) => Effect.Effect<void> }
>()("@kvitbit/core/modules/imports/jobs/ImportSessionJobs") {}

export class StartedImportSessions extends Context.Service<
  StartedImportSessions,
  Ref.Ref<ReadonlyArray<ImportSessionWake>>
>()("@kvitbit/core/modules/imports/jobs/StartedImportSessions") {}

export const ImportSessionJobsMemory: Layer.Layer<ImportSessionJobs | StartedImportSessions> =
  StartedImportSessions.pipe(
    Effect.map((started) =>
      ImportSessionJobs.of({
        start: Effect.fn("ImportSessionJobs.start")((wake) =>
          Ref.update(started, (all) => [...all, wake]),
        ),
      }),
    ),
    Layer.effect(ImportSessionJobs),
    Layer.provideMerge(
      Layer.effect(StartedImportSessions, Ref.make<ReadonlyArray<ImportSessionWake>>([])),
    ),
  );
