import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import { runTurbo } from "./turbo-run/runner";

const exitCode = await runTurbo({ argv: process.argv.slice(2) }).pipe(
  Effect.provide(BunServices.layer),
  Effect.runPromise,
);

process.exit(exitCode);
