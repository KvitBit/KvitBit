/**
 * Workspace numbering series configuration and listing operations.
 */

import {
  DocumentKind as DocumentKindSchema,
  NumberingSeriesId as NumberingSeriesIdSchema,
  NumberingSeriesView,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { authorizeInWorkspace } from "../../policy/Policy";
import { withIdempotency } from "../../shared/idempotency";
import { invalid, storeOnly, today } from "./rules";
import {
  audit,
  jsonString,
  preflight,
  recheck,
  requireOpen,
  type WorkspaceServices,
  type WorkspacesImpl,
} from "./support";

const SeriesInputSchema = Schema.Struct({
  id: Schema.optional(NumberingSeriesIdSchema),
  kind: DocumentKindSchema,
  name: Schema.String,
  pattern: Schema.String,
  nextNumber: Schema.optional(Schema.Finite),
  isDefault: Schema.optional(Schema.Boolean),
});

export const configureSeries = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "series">,
  ...[caller, input, opts]: Parameters<WorkspacesImpl["configureSeries"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "workspace.settings",
  );
  yield* preflight(services, workspaceCaller, workspaceId, "workspace.settings");
  // W3: the next counter is a positive safe integer (NumberingSeriesView.nextCounter is
  // Schema.Int).
  if (
    input.nextNumber !== undefined &&
    !(Number.isSafeInteger(input.nextNumber) && input.nextNumber >= 1)
  ) {
    return yield* invalid(["nextNumber"], "request.malformed");
  }
  return yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId },
      // C6: as saveBankAccount, only a create (no id) uses the request log.
      key: input.id === undefined ? opts?.requestKey : undefined,
      method: "Workspaces.configureSeries",
      payload: { schema: SeriesInputSchema, value: input },
      result: NumberingSeriesView,
    },
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(workspace, "workspace.settings");
      yield* recheck(services, workspaceCaller, workspaceId, "workspace.settings");
      const today_1 = yield* today;
      const { view, before } = yield* services.series.configure(workspaceId, input, today_1);
      // A repeat with the same configuration changes nothing (C6 full replacement).
      if (before !== null && jsonString(before) === jsonString(view)) return view;
      // The default series per kind is part of WorkspaceView, so its revision moves.
      const next = yield* storeOnly(services.repo.updateWorkspace(workspace, workspace.revision));
      yield* audit(caller, workspaceId, "workspace.series.configure", next.revision, [
        { path: `series.${view.id}`, before, after: view },
      ]);
      return view;
    }),
  );
});

export const listSeries = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "series">,
  ...[caller]: Parameters<WorkspacesImpl["listSeries"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.read");
  const today_1 = yield* today;
  return yield* services.series.list(workspaceId, today_1);
});
