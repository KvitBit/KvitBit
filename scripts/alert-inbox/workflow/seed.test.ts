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
import { type GcmAlert, gcmAlert, gcmEmail } from "./fixtures";

const SEED = Bun.fileURLToPath(new URL("./seed-gcm-investigation.ts", import.meta.url));
const PREFIX = "kvitbit-alert-inbox/gcm/";
const PrintedWrite = Schema.fromJsonString(
  Schema.Struct({ key: Schema.String, value: Schema.Struct({ triageRunKey: Schema.String }) }),
);

const triageRun = (dedupKey: string) =>
  gcmAlert({ dedupKey, state: "ALERT", signedDate: "2026-12-20T21:00:00Z" });

const createTriageRuns = (file: string, alerts: ReadonlyArray<GcmAlert>) =>
  Effect.sync(() => {
    const db = new Database(file, { create: true, strict: true });
    db.run("CREATE TABLE workflow_runs(workflow, started_at, input_json)");
    for (const alert of alerts) {
      db.query("INSERT INTO workflow_runs VALUES('kvitbit-alert-triage', ?, ?)").run(
        "2026-12-20",
        JSON.stringify(alert),
      );
    }
    db.close();
  });

test("seed skips other alerts, validates the triage, refuses clashes and writes the index last", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-seed-gcm-" });
    const file = (name: string) => path.join(dir, name);
    // A non-GCM alert is never fetched or grouped.
    const posthog = gcmAlert({
      ...triageRun("ph"),
      state: "ALERT",
      signedDate: "2026-12-20T21:00:00Z",
      fromAddress: "hey@posthog.com",
    });
    yield* createTriageRuns(file("db"), [triageRun("a"), posthog, triageRun("b")]);
    yield* fs.writeFileString(file("mail"), gcmEmail("0.seed"));
    yield* fs.writeFileString(
      file("gcloud"),
      `#!/bin/sh\n[ -z "$GCLOUD_FAIL" ] || { echo "denied" >&2; exit 1; }\ncat "${file("mail")}"\n`,
      { mode: 0o700 },
    );
    // `t3 workflow store list` prints $CLASH; `store set` records the key it writes.
    yield* fs.writeFileString(
      file("t3"),
      `#!/bin/sh\nif [ "$3" = list ]; then echo "$CLASH"; else echo "$4" >> "${file("writes")}"; fi\n`,
      { mode: 0o700 },
    );

    const seed = (triageDedupKey: string, apply: boolean, clash = "", gcloudFail = "") =>
      Effect.gen(function* () {
        const args = [
          SEED,
          ...["--db", file("db"), "--since", "2026", "--gcloud", file("gcloud")],
          ...["--triage-dedup-key", triageDedupKey],
          ...(apply ? ["--apply"] : []),
        ];
        const child = yield* spawner.spawn(
          ChildProcess.make(process.execPath, args, {
            env: {
              PATH: `${dir}:${Bun.env["PATH"] ?? ""}`,
              CLASH: clash,
              GCLOUD_FAIL: gcloudFail,
            },
            extendEnv: true,
          }),
        );
        return yield* Effect.all(
          {
            stdout: child.stdout.pipe(Stream.decodeText, Stream.mkString),
            stderr: child.stderr.pipe(Stream.decodeText, Stream.mkString),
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
    expect(Arr.filter(Str.split(preview.stdout, "\n"), Str.isNonEmpty)).toHaveLength(2);
    expect(preview.stdout).not.toContain('"dedupKey":"ph"');

    // Errors go to stderr, so stdout keeps only the rows.
    const unknown = yield* seed("unknown", true);
    expect(Number(unknown.exitCode)).not.toBe(0);
    expect(unknown.stdout).toBe("");
    expect(unknown.stderr).toContain("--triage-dedup-key unknown is not evidence");
    const unreadable = yield* seed("b", false, "", "1");
    expect(Number(unreadable.exitCode)).not.toBe(0);
    expect(unreadable.stdout).toBe("");
    expect(unreadable.stderr).toContain("denied");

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
