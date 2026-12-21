import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { checkConfigPaths } from "./check-config-paths";

const effectConfig = `{
  "compilerOptions": {
    "plugins": [
      {
        "name": "@effect/language-service",
        "overrides": [
          // Convention patterns rooted at ** may match nothing.
          { "include": ["**/*.spec.tsx", "src/present.ts"], "options": {} },
          {
            "include": [
              "src/present.ts",
              "src/moved.ts",
              "src/lib/*.ts",
              "src/lib/*.tsx",
              "src/{present,gone}.ts",
              "gone/*.ts",
              "src/lib"
            ],
            "options": {}
          }
        ]
      }
    ]
  }
}
`;

const baseline = {
  schemaVersion: 1,
  calibrationFactor: 0.0725,
  maxScore: 30,
  entries: {
    "src/present.ts::kept": { score: 40 },
    "app/[id].tsx::Route": { score: 45 },
    "app/[gone].tsx::Route": { score: 45 },
    "src/moved.ts::first": { score: 50 },
    "src/moved.ts::second": { score: 60 },
  },
};

test("reports override includes and baseline files that match nothing, once each", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-config-paths-" });
    yield* fs.makeDirectory(path.join(root, "src/lib"), { recursive: true });
    yield* fs.writeFileString(path.join(root, "src/present.ts"), "");
    yield* fs.writeFileString(path.join(root, "src/lib/helper.ts"), "");
    // A glob would read [id] as a character class and miss the literal route file.
    yield* fs.makeDirectory(path.join(root, "app"), { recursive: true });
    yield* fs.writeFileString(path.join(root, "app/[id].tsx"), "");
    yield* fs.writeFileString(path.join(root, "tsconfig.effect.json"), effectConfig);
    yield* fs.writeFileString(
      path.join(root, "crapload-crap-baseline.json"),
      JSON.stringify(baseline),
    );

    const issues = yield* checkConfigPaths(root);
    expect(issues).toEqual([
      'tsconfig.effect.json: override include "src/moved.ts" matches no file',
      'tsconfig.effect.json: override include "src/lib/*.tsx" matches no file',
      'tsconfig.effect.json: override include "src/{present,gone}.ts" names missing file "src/gone.ts"',
      'tsconfig.effect.json: override include "gone/*.ts" matches no file',
      'tsconfig.effect.json: override include "src/lib" matches no file',
      'crapload-crap-baseline.json: entry file "app/[gone].tsx" matches no file',
      'crapload-crap-baseline.json: entry file "src/moved.ts" matches no file',
    ]);
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));

test("a tree whose override includes and baseline files all exist passes", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-config-paths-" });
    yield* fs.makeDirectory(path.join(root, "src"), { recursive: true });
    yield* fs.writeFileString(path.join(root, "src/present.ts"), "");
    yield* fs.writeFileString(
      path.join(root, "tsconfig.effect.json"),
      '{ "compilerOptions": { "plugins": [{ "overrides": [{ "include": ["src/present.ts"] }] }] } }',
    );
    yield* fs.writeFileString(
      path.join(root, "crapload-crap-baseline.json"),
      JSON.stringify({ ...baseline, entries: { "src/present.ts::kept": { score: 40 } } }),
    );

    const issues = yield* checkConfigPaths(root);
    expect(issues).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));
