import * as Fn from "effect/Function";
import type { NativeUpdateOffer } from "./native-release";
import type { ReadyUpdate } from "./ota-update";

/**
 * The one update banner the app shows at a time. A new native APK wins over a
 * downloaded JS update or a rollback: the APK carries the current JS too, and
 * a reload can't fix a runtime the server no longer publishes for.
 */
export type UpdatePrompt =
  | ({ readonly kind: "native-release" } & NativeUpdateOffer)
  | { readonly kind: "ota-update"; readonly updateId: string }
  | { readonly kind: "roll-back" };

/** What the user dismissed this session, keyed per offered update. */
export interface UpdatePromptDismissals {
  readonly versionCodes: ReadonlySet<number>;
  readonly updateIds: ReadonlySet<string>;
  readonly rollBack: boolean;
}

export const noUpdatePromptDismissals: UpdatePromptDismissals = {
  versionCodes: new Set(),
  updateIds: new Set(),
  rollBack: false,
};

/**
 * Picks the prompt from the newest native offer and the update a reload would
 * launch. `runsEmbeddedUpdate` is `Updates.isEmbeddedLaunch`: an app already
 * on its embedded update gains nothing from reloading after a rollback.
 */
export const selectUpdatePrompt = ({
  nativeUpdate,
  readyUpdate,
  runsEmbeddedUpdate,
  dismissals = noUpdatePromptDismissals,
}: {
  readonly nativeUpdate?: NativeUpdateOffer | undefined;
  readonly readyUpdate: ReadyUpdate | undefined;
  readonly runsEmbeddedUpdate: boolean;
  readonly dismissals?: UpdatePromptDismissals;
}): UpdatePrompt | undefined => {
  if (nativeUpdate !== undefined && !dismissals.versionCodes.has(nativeUpdate.versionCode)) {
    return { kind: "native-release", ...nativeUpdate };
  }
  if (readyUpdate === undefined) return undefined;
  if (readyUpdate.kind === "embedded") {
    return runsEmbeddedUpdate || dismissals.rollBack ? undefined : { kind: "roll-back" };
  }
  return dismissals.updateIds.has(readyUpdate.updateId)
    ? undefined
    : { kind: "ota-update", updateId: readyUpdate.updateId };
};

export const dismissUpdatePrompt: {
  (prompt: UpdatePrompt): (dismissals: UpdatePromptDismissals) => UpdatePromptDismissals;
  (dismissals: UpdatePromptDismissals, prompt: UpdatePrompt): UpdatePromptDismissals;
} = Fn.dual(
  2,
  (dismissals: UpdatePromptDismissals, prompt: UpdatePrompt): UpdatePromptDismissals => {
    switch (prompt.kind) {
      case "native-release":
        return {
          ...dismissals,
          versionCodes: new Set(dismissals.versionCodes).add(prompt.versionCode),
        };
      case "ota-update":
        return {
          ...dismissals,
          updateIds: new Set(dismissals.updateIds).add(prompt.updateId),
        };
      case "roll-back":
        return { ...dismissals, rollBack: true };
    }
  },
);

/**
 * The update state after a check. A downloaded update or rollback stays
 * ready until the reload, so a later empty or failed check keeps it, and a
 * newer one replaces it: a reload launches only the newest.
 */
export const nextReadyUpdate: {
  (found: ReadyUpdate | undefined): (previous: ReadyUpdate | undefined) => ReadyUpdate | undefined;
  (previous: ReadyUpdate | undefined, found: ReadyUpdate | undefined): ReadyUpdate | undefined;
} = Fn.dual(
  2,
  (previous: ReadyUpdate | undefined, found: ReadyUpdate | undefined) => found ?? previous,
);
