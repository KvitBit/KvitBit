/** Unified clipboard helper over expo-clipboard with web navigator fallback. */
import * as Effect from "effect/Effect";
import * as Clipboard from "expo-clipboard";
import { fromMobilePromise, runMobileEffect } from "../runtime/request-intent";

/** Copies text to clipboard using expo-clipboard, falling back to the browser clipboard API. */
export const copyToClipboard = Effect.fn("Platform.copyToClipboard")((value: string) =>
  fromMobilePromise(() => Clipboard.setStringAsync(value)).pipe(
    Effect.catch(() => {
      const clipboard = globalThis.navigator?.clipboard;
      return clipboard?.writeText === undefined
        ? Effect.succeed(false)
        : fromMobilePromise(() => clipboard.writeText(value)).pipe(Effect.as(true));
    }),
    Effect.orElseSucceed(() => false),
  ),
);

/** Promise-returning convenience wrapper around `copyToClipboard`. */
export const copyText = (value: string): Promise<boolean> =>
  runMobileEffect(copyToClipboard(value));
