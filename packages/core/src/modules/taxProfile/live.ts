/** The Tax Profile operations, run against `Services`; ./layer.ts binds them. */
import type { Caller, TaxProfileView, WorkspaceId } from "@kvitbit/domain/contract";
import { Forbidden, TaxProfile } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { can } from "../../policy/can";
import { authorizeInWorkspace, type WorkspaceCaller } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import type { IdGenerator } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { decodeInput } from "../contacts/input";
import { WorkspacesRepo } from "../workspaces/repo";
import { failIssues, nowIso, today } from "../workspaces/rules";
import { taxProfileChanges } from "./changes";
import { type TaxProfileRow, TaxProfilesRepo } from "./repo";
import { taxProfileIssues } from "./validate";

export type Services = CoreStore | IdGenerator | TaxProfilesRepo | WorkspacesRepo;

const ACTION = "workspace.settings";

const toView = (row: TaxProfileRow | null): TaxProfileView =>
  row === null
    ? { profile: null, revision: 0, updatedAt: null }
    : { profile: row.profile, revision: row.revision, updatedAt: row.updatedAt };

/**
 * Under the Workspace row lock, as the Workspaces settings writes: a closed Workspace (W5) and
 * a stored role that no longer allows the write (R1) fail before the revision check (C2).
 */
const lockOpen = Effect.fn("TaxProfiles.lockOpen")(function* (
  caller: WorkspaceCaller,
  workspaceId: WorkspaceId,
) {
  const workspaces = yield* WorkspacesRepo;
  const row = yield* workspaces
    .lockWorkspace(workspaceId)
    .pipe(Effect.catchTag("NotFound", (e) => Effect.die(e)));
  if (row.closed) return yield* Forbidden.make({ action: ACTION });
  if (caller._tag !== "Member") return;
  const stored = yield* workspaces.findMembership(workspaceId, caller.userId);
  if (Option.isNone(stored) || !can({ ...caller, role: stored.value.role }, ACTION)) {
    return yield* Forbidden.make({ action: ACTION });
  }
});

export const defaults = Effect.fn("TaxProfiles.defaults")(function* (caller: Caller) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "taxProfile.export");
  const row = yield* TaxProfilesRepo.use((repo) => repo.get(workspaceId));
  if (row === null) return {};
  const { officeCode, workplaceCode, subjectType, defaultExpenseMode } = row.profile;
  return { officeCode, workplaceCode, subjectType, defaultExpenseMode };
});

export const get = Effect.fn("TaxProfiles.get")(function* (caller: Caller) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, ACTION);
  const row = yield* TaxProfilesRepo.use((repo) => repo.get(workspaceId));
  return toView(row);
});

export const save = Effect.fn("TaxProfiles.save")(function* (
  caller: Caller,
  input: TaxProfile,
  expectedRevision: number,
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(caller, ACTION);
  const profile = yield* decodeInput(TaxProfile, input);
  const date = yield* today;
  const now = yield* nowIso;
  const repo = yield* TaxProfilesRepo;
  const store = yield* CoreStore;
  const row = yield* store.transaction(
    Effect.gen(function* () {
      yield* lockOpen(workspaceCaller, workspaceId);
      yield* failIssues(taxProfileIssues(profile, date));
      const before = yield* repo.get(workspaceId);
      const next = yield* repo.save(workspaceId, profile, expectedRevision, now);
      const changes = taxProfileChanges(before?.profile ?? null, profile);
      if (changes.length > 0) {
        yield* appendAudit(caller, {
          workspaceId,
          subject: { entity: "TaxProfile", id: workspaceId },
          action: "workspace.taxProfile.update",
          revision: next.revision,
          changes,
        });
      }
      return next;
    }),
  );
  return toView(row);
});
