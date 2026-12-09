/**
 * `LocalClock` on the platform clock: intent ids and request keys are UUIDv7 minted from the
 * Effect `Clock`, so a test clock drives them too.
 */

import { uuidV7 } from "@kvitbit/ui-port/api";
import { LocalClock } from "@kvitbit/ui-port/local";
import * as Clock from "effect/Clock";
import * as Layer from "effect/Layer";

export const ClockLive: Layer.Layer<LocalClock> = Layer.succeed(LocalClock)({
  now: Clock.currentTimeMillis,
  uuid: uuidV7,
});
