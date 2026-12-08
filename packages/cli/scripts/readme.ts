/** Writes `packages/cli/README.md` from the shared CLI spec (`bun run readme:generate`). */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { cliReadme } from "./readmeText";

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(import.meta.dirname, "..", "README.md");
  yield* fs.writeFileString(target, cliReadme());
  yield* Effect.log(`Wrote ${target}`);
});

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)));
