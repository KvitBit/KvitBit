/**
 * The palette's subscriptions: `Ctrl/Cmd+K` on every page of the site, and the connection while
 * the palette is open (commands that need the server show as unavailable offline).
 */

import { Subscription } from "@effect/ui";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { matchesShortcut } from "../../ui/sdk";
import { Message, type Model } from "../root";

const applePlatform = /Mac|iPhone|iPad|iPod/i;

const isApplePlatform = (): boolean =>
  globalThis.navigator !== undefined &&
  applePlatform.test(navigator.platform || navigator.userAgent);

export const paletteShortcut = Subscription.make(
  "command-palette",
  Stream.suspend(() =>
    Stream.fromEventListener<KeyboardEvent>(globalThis, "keydown").pipe(
      Stream.filter((event) => !event.repeat && matchesShortcut(event, "mod+k", isApplePlatform())),
      Stream.tap((event) => Effect.sync(() => event.preventDefault())),
      Stream.map(() => Message.PressedPaletteShortcut()),
    ),
  ),
);

const connection = Subscription.make(
  "command-palette-online",
  Stream.suspend(() =>
    Stream.merge(
      Stream.fromEventListener(globalThis, "online").pipe(Stream.as(true)),
      Stream.fromEventListener(globalThis, "offline").pipe(Stream.as(false)),
    ).pipe(Stream.map((online) => Message.ChangedPaletteOnline({ online }))),
  ),
);

export const paletteSubscriptions = (model: Model) =>
  model.palette.open ? [paletteShortcut, connection] : [paletteShortcut];
