/** Entry point of the published `kvitbit` binary (Node.js 22.14+ or Bun). */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { run } from "./cli";

const program = run(process.argv.slice(2)).pipe(
  Effect.flatMap((code) =>
    Effect.sync(() => {
      process.exitCode = code;
    }),
  ),
  Effect.provide([NodeServices.layer, FetchHttpClient.layer]),
);

NodeRuntime.runMain(program);
