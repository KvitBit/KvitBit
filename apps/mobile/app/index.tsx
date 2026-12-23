import type { WorkspaceSlug } from "@kvitbit/domain/contract";
import type { Remote } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import { Redirect } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { onboardingStore } from "../src/features/onboarding/onboarding-persistence";
import { forkFeatureEffect } from "../src/features/shared/ui-effect";
import { hrefOf } from "../src/navigation/routes";
import { useViewerPreferences } from "../src/preferences/viewer-preferences-context";
import { useRemote } from "../src/runtime/api-runtime";
import { useSession } from "../src/session/session-provider";
import { ScreenSkeleton } from "../src/ui/skeleton";
import { pickWorkspace } from "../src/workspace/last-workspace";

interface PendingOnboarding {
  readonly key: string;
  readonly pending: boolean;
}

/** Launch: sign in, onboard (no Workspace yet or incomplete onboarding) or open the last Workspace's dashboard. */
export default function Index() {
  const session = useSession();
  const { loadLastWorkspace } = useViewerPreferences();
  const signedIn = session.state.status === "signed-in";
  const userId = session.state.status === "signed-in" ? session.state.user.id : null;
  const onboardingScopeKey = userId === null ? null : `${session.origin}\0${userId}`;
  const [remembered, setRemembered] = useState<string | null | undefined>(undefined);
  const [pendingOnboarding, setPendingOnboarding] = useState<PendingOnboarding | undefined>(
    undefined,
  );
  const onboardingChecked =
    onboardingScopeKey !== null && pendingOnboarding?.key === onboardingScopeKey;
  const shouldLoadWorkspaces = signedIn && onboardingChecked && !pendingOnboarding.pending;
  const workspaces = useRemote(
    useMemo(
      () => (shouldLoadWorkspaces ? (api: OnlineClient) => api.myWorkspaces.listMine() : null),
      [shouldLoadWorkspaces],
    ),
  );

  useEffect(() => {
    Effect.promise(loadLastWorkspace).pipe(Effect.map(setRemembered), forkFeatureEffect);
  }, [loadLastWorkspace]);

  useRestoreOnboarding(session.origin, userId, onboardingScopeKey, setPendingOnboarding);

  return launchDestination({
    signedIn,
    onboardingScopeKey,
    pendingOnboarding,
    workspaces: workspaces.state,
    remembered,
  });
}

function useRestoreOnboarding(
  origin: string,
  userId: string | null,
  onboardingScopeKey: string | null,
  setPendingOnboarding: (state: PendingOnboarding | undefined) => void,
) {
  useEffect(() => {
    if (userId === null || onboardingScopeKey === null) {
      setPendingOnboarding(undefined);
      return;
    }
    let cancelled = false;
    const restore = Effect.map(
      Effect.promise(() => onboardingStore.read(origin, userId)),
      (record) => {
        if (!cancelled) setPendingOnboarding({ key: onboardingScopeKey, pending: record !== null });
      },
    );
    forkFeatureEffect(restore);
    return () => {
      cancelled = true;
    };
  }, [origin, userId, onboardingScopeKey, setPendingOnboarding]);
}

function launchDestination({
  signedIn,
  onboardingScopeKey,
  pendingOnboarding,
  workspaces,
  remembered,
}: {
  readonly signedIn: boolean;
  readonly onboardingScopeKey: string | null;
  readonly pendingOnboarding: PendingOnboarding | undefined;
  readonly workspaces: Remote<
    ReadonlyArray<{ readonly slug: WorkspaceSlug; readonly closed: boolean }>
  >;
  readonly remembered: string | null | undefined;
}) {
  if (!signedIn) return <Redirect href="/sign-in" />;
  if (pendingOnboarding === undefined || pendingOnboarding.key !== onboardingScopeKey) {
    return <ScreenSkeleton />;
  }
  if (pendingOnboarding.pending) return <Redirect href="/onboarding" />;
  if (workspaces._tag !== "Ready" || remembered === undefined) return <ScreenSkeleton />;
  const target = pickWorkspace(workspaces.value, remembered);
  if (target === null) return <Redirect href="/onboarding" />;
  return <Redirect href={hrefOf({ _tag: "Dashboard", ws: target.slug })} />;
}
