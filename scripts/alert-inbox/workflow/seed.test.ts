import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { gcmAlert, gcmEmail } from "./fixtures";

const SEED = Bun.fileURLToPath(new URL("./seed-gcm-investigation.ts", import.meta.url));
const PREFIX = "kvitbit-alert-inbox/gcm/";
const PrintedWrite = Schema.fromJsonString(
  Schema.Struct({ key: Schema.String, value: Schema.Struct({ triageRunKey: Schema.String }) }),
);

const createTriageRuns = (file: string, keys: ReadonlyArray<string>) =>
  Effect.sync(() => {
    const db = new Database(file, { create: true, strict: true });
    db.run("CREATE TABLE workflow_runs(workflow, started_at, input_json)");
    for (const dedupKey of keys) {
      const alert = gcmAlert({ dedupKey, state: "ALERT", signedDate: "2026-12-20T21:00:00Z" });
      db.query("INSERT INTO workflow_runs VALUES('kvitbit-alert-triage', ?, ?)").run(
        "2026-12-20",
        JSON.stringify(alert),
      );
    }
    db.close();
  });

test("seed validates the selected triage, refuses clashes and publishes the index last", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-seed-gcm-" });
    const file = (name: string) => path.join(dir, name);
    yield* createTriageRuns(file("db"), ["a", "b"]);
    yield* fs.writeFileString(file("mail"), gcmEmail("0.seed"));
    yield* fs.writeFileString(file("gcloud"), `#!/bin/sh\ncat "${file("mail")}"\n`, {
      mode: 0o700,
    });
    // `t3 workflow store list` prints $CLASH; `store set` records the key it writes.
    yield* fs.writeFileString(
      file("t3"),
      `#!/bin/sh\nif [ "$3" = list ]; then echo "$CLASH"; else echo "$4" >> "${file("writes")}"; fi\n`,
      { mode: 0o700 },
    );

    const seed = (triageDedupKey: string, apply: boolean, clash = "") =>
      Effect.gen(function* () {
        const args = [
          SEED,
          ...["--db", file("db"), "--since", "2026", "--gcloud", file("gcloud")],
          ...["--triage-dedup-key", triageDedupKey],
          ...(apply ? ["--apply"] : []),
        ];
        const child = yield* spawner.spawn(
          ChildProcess.make(process.execPath, args, {
            env: { PATH: `${dir}:${Bun.env["PATH"] ?? ""}`, CLASH: clash },
            extendEnv: true,
          }),
        );
        return yield* Effect.all(
          {
            stdout: child.stdout.pipe(Stream.decodeText, Stream.mkString),
            exitCode: child.exitCode,
          },
          { concurrency: "unbounded" },
        );
      }).pipe(Effect.scoped);

    const preview = yield* seed("b", false);
    expect(Number(preview.exitCode)).toBe(0);
    const first = yield* Schema.decodeEffect(PrintedWrite)(
      Arr.headNonEmpty(Str.split(preview.stdout, "\n")),
    );
    expect(first).toEqual({
      key: `${PREFIX}investigations/a`,
      value: { triageRunKey: "alert/b" },
    });

    expect(Number((yield* seed("unknown", true)).exitCode)).not.toBe(0);
    expect(Number((yield* seed("b", true, `${PREFIX}index`)).exitCode)).not.toBe(0);
    const wroteEarly = yield* fs.exists(file("writes"));
    expect(wroteEarly).toBe(false);

    expect(Number((yield* seed("b", true)).exitCode)).toBe(0);
    const writes = yield* fs.readFileString(file("writes"));
    expect(Str.split(Str.trim(writes), "\n")).toEqual([
      `${PREFIX}investigations/a`,
      `${PREFIX}index`,
    ]);
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));
