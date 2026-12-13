import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withPlugins, XML } from "expo/config-plugins";
import app from "../app.json" with { type: "json" };

test("Android backup and device transfer keep SecureStore and SQLite files local", async () => {
  expect(app.expo.plugins).toContain("expo-secure-store");
  const { manifest } = withPlugins(
    { ...app.expo, _internal: { projectRoot: join(import.meta.dir, "..") } },
    ["expo-secure-store"],
  ).mods.android;
  const application = { $: { "android:name": ".MainApplication" } };
  await manifest({ modRequest: {}, modResults: { manifest: { application: [application] } } });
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
});
