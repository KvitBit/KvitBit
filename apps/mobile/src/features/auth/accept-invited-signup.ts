import type { InvitationToken } from "@kvitbit/domain/contract";
import { err, UiError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import type { ApiRunner } from "../../runtime/api-runtime";
import { runFeatureEffect } from "../shared/ui-effect";

/** Uses the new credentials immediately, before React has rebuilt its API provider. */
export const acceptInvitedSignup = (input: {
  readonly token: InvitationToken;
  readonly createRunner: () => (ApiRunner & { readonly dispose: () => Promise<void> }) | undefined;
}) =>
  runFeatureEffect(
    Effect.suspend(() => {
      const api = input.createRunner();
      if (api === undefined) return Effect.succeed(err(UiError.offline));
      return Effect.acquireUseRelease(
        Effect.succeed(api),
        (runner) =>
          Effect.promise(() =>
            runner.run((client) => client.invitations.accept({ params: { token: input.token } })),
          ),
        (runner) => Effect.promise(runner.dispose),
      );
    }),
  );
