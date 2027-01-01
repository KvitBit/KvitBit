import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Str from "effect/String";
import { prepareCopy, schemaDrift } from "./check-schema-drift";

const root = `${import.meta.dir}/..`;
const contacts = "packages/db/src/schema/contacts.ts";
// drizzle-kit reads only what this file exports.
const schemaIndex = "packages/db/src/schema/index.ts";
const addedSnapshot = /added packages\/db\/drizzle\/[^/]+\/snapshot\.json/;

const edit = Effect.fn(function* (copy: string, file: string, change: (source: string) => string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(copy, file);
  const source = yield* fs.readFileString(target);
  const changed = change(source);
  if (changed === source) return yield* Effect.die(`The edit did not change ${file}`);
  yield* fs.writeFileString(target, changed);
});

const inCopy = <A, E>(
  use: (
    copy: string,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | BunServices.BunServices>,
) =>
  prepareCopy(root).pipe(
    Effect.flatMap(use),
    Effect.scoped,
    Effect.provide(BunServices.layer),
    Effect.runPromise,
  );

const driftAfter = (file: string, change: (source: string) => string) =>
  inCopy((copy) =>
    edit(copy, file, change).pipe(Effect.andThen(schemaDrift(copy)), Effect.map(Arr.join("\n"))),
  );

test("accepts the committed schema and snapshots", async () => {
  expect(await inCopy((copy) => schemaDrift(copy))).toEqual([]);
}, 60_000);

test("rejects a new table and reports the generated, untracked migration", async () => {
  const drift = await driftAfter(
    schemaIndex,
    (source) =>
      `${source}
import { pgTable, text } from "drizzle-orm/pg-core";
export const driftProbe = pgTable("drift_probe", { id: text("id") });
`,
  );
  expect(drift).toMatch(addedSnapshot);
  expect(drift).toContain('CREATE TABLE "drift_probe"');
}, 60_000);

test("rejects a snapshot whose SQL migration is missing", async () => {
  const orphan = "packages/db/drizzle/20261123175822_init/migration.sql";
  const drift = await inCopy((copy) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.remove(path.join(copy, orphan));
      return yield* schemaDrift(copy);
    }),
  );
  expect(drift).toContain(`missing ${orphan}`);
}, 60_000);

test("rejects a rename without waiting for an answer", async () => {
  const drift = await driftAfter(contacts, Str.replace('text("ico")', 'text("ico_renamed")'));
  expect(drift).toContain("missing_hints");
  expect(drift).toContain("ico_renamed");
}, 60_000);

test("rejects a schema that does not load", async () => {
  const drift = await driftAfter(
    contacts,
    (source) => `${source}\nthrow new Error("broken schema");\n`,
  );
  expect(drift).toContain("broken schema");
}, 60_000);

test("stops drizzle-kit at the time limit", async () => {
  const error = await inCopy((copy) => Effect.flip(schemaDrift(copy, "1 millis")));
  expect(error.message).toBe("drizzle-kit generate timed out");
}, 60_000);
