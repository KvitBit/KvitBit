/**
 * `LocalClock` on the platform clock: intent ids and request keys are UUIDv7 minted from the
 * Effect `Clock`, so a test clock drives them too.
 */

import * as Clock from "effect/Clock";
import * as Layer from "effect/Layer";

import { uuidV7 } from "../api/request-key";
import { LocalClock } from "./ports";

export const ClockLive: Layer.Layer<LocalClock> = Layer.succeed(LocalClock)({
  now: Clock.currentTimeMillis,
  uuid: uuidV7,
});
