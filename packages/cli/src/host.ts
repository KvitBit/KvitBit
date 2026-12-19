/**
 * Host OS boundary for the CLI. Only this module and `main.ts` touch `process` or `node:os`;
 * commands and services depend on `CliHost` (and Effect's `Stdio`) so every platform path is
 * testable without mutating globals.
 */
import * as os from "node:os";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";

export interface CliHostService {
  readonly platform: string;
  readonly hostname: Effect.Effect<string>;
  readonly homedir: Effect.Effect<Option.Option<string>>;
}

export class CliHost extends Context.Service<CliHost, CliHostService>()(
  "@kvitbit/cli/host/CliHost",
) {}

export const CliHostLive: Layer.Layer<CliHost> = Layer.sync(CliHost, () =>
  CliHost.of({
    platform: process.platform,
    hostname: Effect.sync(() => os.hostname()),
    // os.homedir() throws when neither HOME nor the user database names one.
    homedir: Effect.try({
      try: () => os.homedir(),
      catch: () => "homedir_unavailable" as const,
    }).pipe(Effect.option),
  }),
);
