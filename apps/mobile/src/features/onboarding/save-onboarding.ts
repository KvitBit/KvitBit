import type {
  BankAccountInput,
  IssuingEntityPatch,
  NewWorkspace,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import {
  type ApiResult,
  describeError,
  err,
  idempotencyHeaders,
  ifMatchHeaders,
  ok,
  UiError,
} from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { ApiRunner } from "../../runtime/api-runtime";
import {
  fromMobilePromise,
  isRequestIntentExpired,
  runMobileEffect,
  runRequestIntent,
  settlesRequestIntent,
} from "../../runtime/request-intent";
import {
  type OnboardingFormFields,
  type OnboardingProgress,
  type OnboardingScope,
  type OnboardingStep,
  type OnboardingStore,
  type OnboardingWorkspaceRef,
  onboardingOwner,
  onboardingStore,
} from "./onboarding-persistence";

const decodeWorkspaceId = Schema.decodeUnknownEffect(WorkspaceId);

const toWorkspaceRef = Effect.fn("Onboarding.workspaceRef")(function* (workspace: WorkspaceView) {
  const id = yield* decodeWorkspaceId(workspace["id"]);
  return { id, slug: workspace.slug, revision: workspace.revision };
});

const decodeJsonObject = Schema.decodeUnknownResult(Schema.JsonObject);
const includesPatch = (stored: Schema.Json, patch: Schema.Json): boolean => {
  const expected = decodeJsonObject(patch);
  if (Result.isFailure(expected)) return stored === patch;
  const actual = decodeJsonObject(stored);
  return (
    Result.isSuccess(actual) &&
    Arr.every(Rec.toEntries(expected.success), ([key, value]) => {
      const current = actual.success[key];
      return current !== undefined && includesPatch(current, value);
    })
  );
};
const isJson = Schema.is(Schema.Json);

export interface SaveOnboardingOptions {
  readonly scope: OnboardingScope;
  readonly fields: OnboardingFormFields;
  readonly step?: OnboardingStep;
  readonly progress: OnboardingProgress | null;
  readonly onProgress: (next: OnboardingProgress | null) => void;
  readonly store?: OnboardingStore;
}

interface OnboardingInput {
  readonly workspace: NewWorkspace;
  readonly issuingEntity: IssuingEntityPatch | null;
  readonly bank: BankAccountInput | null;
}

type SaveStep = "workspace" | "issuer" | "bank";

interface SaveResult {
  readonly step: SaveStep;
  readonly result: ApiResult<OnboardingWorkspaceRef>;
}

const stageFailure = (step: SaveStep, error: UiError) =>
  ({ _tag: "OnboardingStepFailed", step, error }) as const;

const persistOrFail = <A, E>(step: SaveStep, effect: Effect.Effect<A, E>) =>
  Effect.mapError(effect, () => stageFailure(step, UiError.offline));

function onboardingCheckpoint(options: SaveOnboardingOptions) {
  const { scope, fields, onProgress } = options;
  const store = options.store ?? onboardingStore;
  const owner = onboardingOwner(scope);
  const persistState = Effect.fn("Onboarding.persistState")(function* (
    progress: OnboardingProgress | null,
    step: OnboardingStep,
  ) {
    yield* fromMobilePromise(() =>
      store.write({
        version: 1,
        origin: scope.origin,
        userId: scope.userId,
        step,
        progress,
        fields,
      }),
    );
    onProgress(progress);
  });

  const clearState = Effect.fn("Onboarding.clearState")(function* () {
    yield* fromMobilePromise(() => store.clear(scope.origin, scope.userId));
    onProgress(null);
  });

  const loadProgress = Effect.fn("Onboarding.loadProgress")(function* () {
    if (options.progress !== null) return options.progress;
    const persisted = yield* fromMobilePromise(() => store.read(scope.origin, scope.userId));
    const progress = persisted?.progress ?? null;
    if (progress !== null) onProgress(progress);
    return progress;
  });

  return { owner, persistState, clearState, loadProgress };
}

type OnboardingCheckpoint = ReturnType<typeof onboardingCheckpoint>;

const createWorkspace = Effect.fn("Onboarding.createWorkspace")(function* (
  api: ApiRunner,
  input: OnboardingInput,
  checkpoint: OnboardingCheckpoint,
  step: OnboardingStep,
) {
  const { owner, persistState, clearState } = checkpoint;
  yield* persistOrFail("workspace", persistState(null, step));

  const issuerSaved = input.issuingEntity === null;
  const hasFollowup = !issuerSaved || input.bank !== null;
  let progress: OnboardingProgress | null = null;

  const recordWorkspace = Effect.fn("Onboarding.recordWorkspace")(function* (
    workspace: WorkspaceView,
  ) {
    const ref = yield* toWorkspaceRef(workspace);
    const next = { workspace: ref, issuerSaved };
    yield* hasFollowup ? persistState(next, 3) : clearState();
    progress = next;
  });

  const result = yield* Effect.promise(() =>
    runRequestIntent(
      owner,
      "onboard/workspace",
      input.workspace,
      (key) =>
        api.run((client) =>
          client.myWorkspaces.create({
            headers: idempotencyHeaders(key),
            payload: input.workspace,
          }),
        ),
      (workspace) => runMobileEffect(recordWorkspace(workspace)),
    ),
  );
  if (result._tag === "Err") {
    if (!isRequestIntentExpired(result.error) && settlesRequestIntent(result)) {
      yield* Effect.ignore(clearState());
    }
    return yield* Effect.fail(stageFailure("workspace", result.error));
  }
  return progress ?? { workspace: yield* toWorkspaceRef(result.value), issuerSaved };
});

function containsIssuingEntityPatch(workspace: WorkspaceView, patch: IssuingEntityPatch): boolean {
  const entity = workspace["issuingEntity"];
  return isJson(entity) && isJson(patch) && includesPatch(entity, patch);
}

const updateIssuer = Effect.fn("Onboarding.updateIssuer")(function* (
  api: ApiRunner,
  workspace: OnboardingWorkspaceRef,
  patch: IssuingEntityPatch,
) {
  const workspaceId = workspace.id;
  const result = yield* Effect.promise(() =>
    api.run((client) =>
      client.workspace.updateIssuingEntity({
        params: { workspaceId },
        headers: ifMatchHeaders(workspace.revision),
        payload: patch,
      }),
    ),
  );
  if (result._tag === "Ok" || !describeError(result.error).staleRevision) return result;

  // The PATCH may have committed before its response was lost. Continue only
  // if the current entity already contains every edit from this attempt.
  const current = yield* Effect.promise(() =>
    api.store((store) => store.lookup({ kind: "workspace", workspaceId, policy: "serverOnly" })),
  );
  return current._tag === "Ok" && containsIssuingEntityPatch(current.value, patch)
    ? current
    : result;
});

const saveIssuer = Effect.fn("Onboarding.saveIssuer")(function* (
  api: ApiRunner,
  input: OnboardingInput,
  checkpoint: OnboardingCheckpoint,
  progress: OnboardingProgress,
) {
  const patch = input.issuingEntity;
  if (progress.issuerSaved || patch === null) return progress;

  const { persistState, clearState } = checkpoint;
  yield* persistOrFail("issuer", persistState(progress, 3));
  const result = yield* updateIssuer(api, progress.workspace, patch);
  if (result._tag === "Err") {
    yield* Effect.ignore(persistState(progress, 1));
    return yield* Effect.fail(stageFailure("issuer", result.error));
  }

  const next = { workspace: yield* toWorkspaceRef(result.value), issuerSaved: true };
  yield* persistOrFail("issuer", input.bank === null ? clearState() : persistState(next, 3));
  return next;
});

const saveBank = Effect.fn("Onboarding.saveBank")(function* (
  api: ApiRunner,
  bank: BankAccountInput,
  checkpoint: OnboardingCheckpoint,
  workspaceId: WorkspaceId,
  progress: OnboardingProgress,
) {
  const { owner, persistState, clearState } = checkpoint;
  yield* persistOrFail("bank", persistState(progress, 3));
  const result = yield* Effect.promise(() =>
    runRequestIntent(
      owner,
      `onboard/bank/${workspaceId}`,
      bank,
      (key) =>
        api.run((client) =>
          client.workspace.createBankAccount({
            params: { workspaceId },
            headers: idempotencyHeaders(key),
            payload: bank,
          }),
        ),
      () => runMobileEffect(clearState()),
    ),
  );
  if (result._tag === "Err") return yield* Effect.fail(stageFailure("bank", result.error));
});

const save = Effect.fn("Onboarding.save")(function* (
  api: ApiRunner,
  input: OnboardingInput,
  options: SaveOnboardingOptions,
) {
  const checkpoint = onboardingCheckpoint(options);
  const saved = yield* checkpoint.loadProgress();
  const workspace = saved ?? (yield* createWorkspace(api, input, checkpoint, options.step ?? 3));
  const progress = yield* saveIssuer(api, input, checkpoint, workspace);
  if (input.bank === null) {
    yield* Effect.ignore(checkpoint.clearState());
  } else {
    yield* saveBank(api, input.bank, checkpoint, workspace.workspace.id, progress);
  }
  return { step: "workspace" as const, result: ok({ value: progress.workspace }) };
});

export const saveOnboarding = (...args: Parameters<typeof save>): Promise<SaveResult> =>
  runMobileEffect(
    save(...args).pipe(
      Effect.catchTag("OnboardingStepFailed", ({ step, error }) =>
        Effect.succeed({ step, result: err(error) }),
      ),
      Effect.orElseSucceed(() => ({ step: "workspace" as const, result: err(UiError.offline) })),
    ),
  );
