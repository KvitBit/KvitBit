/** Entry point of the published `kvitbit` binary (Node.js 22.14+ or Bun). */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { run } from "./cli";
import { CliHostLive } from "./host";
import { KeyringLive } from "./keyring";

const appLayer = KeyringLive.pipe(
  Layer.provideMerge(CliHostLive),
  Layer.provideMerge(NodeServices.layer),
  Layer.merge(FetchHttpClient.layer),
);

const program = run(process.argv.slice(2)).pipe(
  Effect.flatMap((code) =>
    Effect.sync(() => {
      process.exitCode = code;
    }),
  ),
  Effect.provide(appLayer),
);

NodeRuntime.runMain(program);
