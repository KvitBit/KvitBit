import type { LocalSessionService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import { useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi } from "../../runtime/api-runtime";
import { useOverlay } from "../../ui";

export interface SignOutConsent {
  readonly session: ApiRunner["session"];
  /** The ordinary "sign out of this device?" question, asked when nothing is unsynced. */
  readonly confirm: Effect.Effect<boolean>;
  /** Asked with the exact durable `unsynced` count before anything is discarded. */
  readonly confirmDiscard: (count: number) => Effect.Effect<boolean>;
}

// A storage failure still signs out: the next user's activation drops this user's databases.
const keepUnsynced = (session: LocalSessionService) =>
  session.signOut("keepUnsynced").pipe(
    Effect.match({
      onSuccess: () => 0,
      onFailure: (error) => (error._tag === "UnsyncedIntents" ? error.count : 0),
    }),
  );

const discardWithConsent = Effect.fnUntraced(function* (consent: SignOutConsent, count: number) {
  if (!(yield* consent.confirmDiscard(count))) return false;
  yield* Effect.promise(() => consent.session((session) => session.signOut("discardUnsynced")));
  return true;
});

/**
 * Wipes this device's local data before the server sign-out (ADR-0014 invariant 5). Unsynced
 * intents are discarded only after the user agreed to the durable count; a cancel keeps the
 * session signed in and every intent untouched. Yields whether sign-out may proceed.
 */
export const signOutWithConsent = Effect.fn("SignOut.consent")(function* (consent: SignOutConsent) {
  const counted = yield* Effect.promise(() => consent.session((session) => session.unsynced));
  const unsynced = counted._tag === "Ok" ? counted.value : 0;
  if (unsynced > 0) return yield* discardWithConsent(consent, unsynced);
  if (!(yield* consent.confirm)) return false;
  const blocked = yield* Effect.promise(() => consent.session(keepUnsynced));
  const remaining = blocked._tag === "Ok" ? blocked.value : 0;
  return remaining === 0 ? true : yield* discardWithConsent(consent, remaining);
});

/** Asks before signing out of this device; the Effect yields whether sign-out may proceed. */
export function useConfirmSignOut(): () => Effect.Effect<boolean> {
  const { t } = useI18n();
  const overlay = useOverlay();
  const api = useApi();
  const ask = (body: string) =>
    Effect.promise(() =>
      overlay.confirm({
        title: t("common.action.signOut"),
        body,
        confirmLabel: t("common.action.signOut"),
        cancelLabel: t("common.action.cancel"),
        destructive: true,
      }),
    );
  return () =>
    signOutWithConsent({
      session: api.session,
      confirm: ask(t("mobile.shared.areYouSureYouWant")),
      confirmDiscard: (count) => ask(t("mobile.sync.signOutUnsynced", { count })),
    });
}
