import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as ChildProcess from "effect/process/ChildProcess";
import { XML } from "expo/config-plugins";
import { runReleaseProcess } from "./release-process.testkit";

test("Android backup and device transfer keep SecureStore and SQLite files local", async () => {
  const result = await runReleaseProcess(
    ChildProcess.make(
      "node",
      [require.resolve("expo/bin/cli"), "config", "--type", "introspect", "--json"],
      { cwd: join(import.meta.dir, "..") },
    ),
  );
  expect(result.exitCode).toBe(0);
  const config = result.stdout.toString();
  const [application] =
    JSON.parse(config)._internal.modResults.android.manifest.manifest.application;
  const root = dirname(require.resolve("expo-secure-store/package.json"));
  const readRules = (attribute) => {
    const reference = application.$[attribute];
    expect(reference).toStartWith("@xml/");
    const file = join(root, "android/src/main/res", `${reference.slice(1)}.xml`);
    return XML.parseXMLAsync(readFileSync(file, "utf8"));
  };
  const legacy = await readRules("android:fullBackupContent");
  const modern = (await readRules("android:dataExtractionRules"))["data-extraction-rules"];
  for (const section of [
    legacy["full-backup-content"],
    modern["cloud-backup"][0],
    modern["device-transfer"][0],
  ]) {
    // Android backs up only included domains. This excludes the entire
    // getDatabasePath() directory, including WAL, SHM and rollback journals.
    expect(section).toEqual({
      include: [{ $: { domain: "sharedpref", path: "." } }],
      exclude: [{ $: { domain: "sharedpref", path: "SecureStore" } }],
    });
  }
}, 30_000);
