/**
 * The AuthClient bound to the current session.
 */
import { useMemo } from "react";
import { passkeyBridge } from "../../platform/passkeys/passkey-bridge";
import { useSession } from "../../session/session-provider";
import { usePushEnrollment } from "../notifications/push-enrollment-context";
import { runFeatureEffect } from "../ui-effect";
import { makeAuthClient } from "./auth-client";
import type { AuthClient } from "./auth-port";

export const useAuthClient = (): AuthClient => {
  const session = useSession();
  const pushEnrollment = usePushEnrollment();
  return useMemo(
    () =>
      makeAuthClient({
        auth: session.auth,
        signedIn: session.signedIn,
        refresh: session.refresh,
        clear: session.clear,
        passkeyBridge,
        beforeSignOut: () => runFeatureEffect(pushEnrollment.revokeCurrent()),
        afterDeleteAccount: () => runFeatureEffect(pushEnrollment.clearLocal()),
      }),
    [
      session.auth,
      session.signedIn,
      session.refresh,
      session.clear,
      pushEnrollment.revokeCurrent,
      pushEnrollment.clearLocal,
    ],
  );
};
