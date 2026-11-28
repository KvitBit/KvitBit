import type { Html } from "@effect/ui/html";
import * as Effect from "effect/Effect";

export const effectRuleProbe = (_h: Html.H<never>) => (
  <div>
    {(() => {
      // ERR_FLOATING_EFFECT
      Effect.succeed("ignored");
      // biome-ignore lint/suspicious/noConsole: Intentional Effect diagnostic. ERR_GLOBAL_CONSOLE
      console.log("example");
      return "sample";
    })()}
  </div>
);
