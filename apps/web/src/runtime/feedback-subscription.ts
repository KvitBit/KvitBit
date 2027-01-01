import { Subscription } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Prefs } from "../app/prefs";
import type { Model } from "../app/root";

export const feedbackSubscription = ({ session, path, prefs }: Model) =>
  session._tag === "SignedIn" && session.user.feedbackEnabled === true
    ? [
        Subscription.make(
          "visual-feedback",
          [session.user.id, path, prefs.locale, prefs.mode] as const,
          ([, , locale, mode]) => openFeedbackStream(locale, mode),
        ),
      ]
    : [];

function openFeedbackStream(locale: Prefs["locale"], mode: Prefs["mode"]) {
  return Stream.unwrap(
    loadFeedbackOverlay().pipe(
      Effect.map(({ mountFeedback }) => runFeedbackOverlay(mountFeedback({ locale, mode }))),
      Effect.orElseSucceed(() => Stream.empty),
    ),
  );
}

function loadFeedbackOverlay() {
  return Effect.tryPromise({
    try: () => import("./feedback/feedback-overlay"),
    catch: () => "feedback-unavailable" as const,
  });
}

function runFeedbackOverlay<E, R>(effect: Effect.Effect<void, E, R>) {
  return Stream.fromEffect(effect).pipe(
    Stream.drain,
    Stream.catch((error) =>
      Stream.fromEffectDrain(Effect.logWarning("Feedback overlay stopped", error)),
    ),
  );
}
