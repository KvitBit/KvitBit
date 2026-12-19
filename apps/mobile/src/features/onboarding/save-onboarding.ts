import type { ProvisionWorkspaceInput, WorkspaceView } from "@kvitbit/domain/contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import { type ApiResult, err, idempotencyHeaders, ok, UiError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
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

export interface SaveOnboardingOptions {
  readonly scope: OnboardingScope;
  readonly fields: OnboardingFormFields;
  readonly step?: OnboardingStep;
  readonly store?: OnboardingStore;
}

const save = Effect.fn("Onboarding.provision")(function* (
  api: ApiRunner,
  input: ProvisionWorkspaceInput,
  options: SaveOnboardingOptions,
): Effect.fn.Return<ApiResult<OnboardingWorkspaceRef>> {
  const { scope, fields } = options;
  const store = options.store ?? onboardingStore;
  const owner = onboardingOwner(scope);
  const step = options.step ?? 3;

  const persisted = yield* fromMobilePromise(() =>
    store.write({
      version: 1,
      origin: scope.origin,
      userId: scope.userId,
      step,
      fields,
    }),
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!persisted) return err(UiError.offline);

  const result = yield* Effect.promise(() =>
    runRequestIntent(
      owner,
      "onboard/provision",
      input,
      (key) =>
        api.run((client) =>
          client.myWorkspaces.provision({
            headers: idempotencyHeaders(key),
            payload: input,
          }),
        ),
      () => store.clear(scope.origin, scope.userId),
    ),
  );
  if (result._tag === "Err") {
    if (!isRequestIntentExpired(result.error) && settlesRequestIntent(result)) {
      yield* Effect.ignore(fromMobilePromise(() => store.clear(scope.origin, scope.userId)));
    }
    return result;
  }
  const ref = yield* toWorkspaceRef(result.value).pipe(
    Effect.map((value) => ok({ value })),
    Effect.orElseSucceed(() => err(UiError.unexpected())),
  );
  return ref;
});

export const saveOnboarding = (
  ...args: Parameters<typeof save>
): Promise<ApiResult<OnboardingWorkspaceRef>> =>
  runMobileEffect(save(...args).pipe(Effect.orElseSucceed(() => err(UiError.offline))));
