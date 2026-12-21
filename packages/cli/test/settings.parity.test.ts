/**
 * Settings, the config file and the package metadata the CLI guide documents, checked against
 * the running CLI, its package.json and the release workflow.
 */
import { describe, expect, test } from "bun:test";
import {
  CLI_BINARY,
  CLI_CONFIG_FILE,
  CLI_INSTALL,
  CLI_NODE_VERSION,
  CLI_PACKAGE,
  CLI_SETTINGS,
  DOC_PAGES,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import packageJson from "../package.json" with { type: "json" };
import { API_KEY, files, runCli, WORKSPACE } from "./harness";

/** A value each setting accepts, so `config show` reports it unchanged (the key is redacted). */
const sample: Readonly<Record<string, { readonly given: string; readonly shown: string }>> = {
  apiKey: { given: API_KEY, shown: "kvb_****cret" },
  workspaceId: { given: WORKSPACE, shown: WORKSPACE },
  baseUrl: { given: "http://localhost:8080", shown: "http://localhost:8080" },
};

describe("settings parity", () => {
  test.each(Arr.map(CLI_SETTINGS, (setting) => [setting.key, setting] as const))(
    "%s: environment variable, flag and default as CLI_SETTINGS lists them",
    async (key, setting) => {
      const value = sample[key];
      expect(value).toBeDefined();
      const { given, shown } = value ?? { given: "", shown: "" };
      const fromEnv = await runCli(["config", "show", "--json"], { env: { [setting.env]: given } });
      expect(fromEnv.json).toMatchObject({ [key]: { value: shown, source: "env" } });
      const fromFlag = await runCli(["config", "show", "--json", `--${setting.flag.name}`, given]);
      expect(fromFlag.json).toMatchObject({ [key]: { value: shown, source: "flag" } });
      const fallback = await runCli(["config", "show", "--json"]);
      expect(fallback.json).toMatchObject({
        [key]: Option.match(setting.fallback, {
          onNone: () => ({ value: null, source: null }),
          onSome: (defaultValue) => ({ value: defaultValue, source: "default" }),
        }),
      });
    },
  );

  test("config set writes CLI_CONFIG_FILE at its mode", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);
    const file = `${set.configDir}/${CLI_CONFIG_FILE.directory}/${CLI_CONFIG_FILE.file}`;
    expect(set.code).toBe(0);
    expect(await files.mode(file)).toBe(CLI_CONFIG_FILE.mode);
  });
});

describe("package parity", () => {
  test("package.json names the package, binary, Node.js version and guide", () => {
    expect(packageJson.name).toBe(CLI_PACKAGE);
    expect(Rec.keys(packageJson.bin)).toEqual([CLI_BINARY]);
    expect(packageJson.engines.node).toBe(`>=${CLI_NODE_VERSION}`);
    expect(packageJson.homepage).toBe(`https://kvitbit.com${DOC_PAGES.cli.path}`);
  });

  test("the Homebrew install command names the tap and formula the release workflow writes", async () => {
    const [owner, tap, formula] = Str.split(
      Str.replace("brew install ", "")(CLI_INSTALL.homebrew),
      "/",
    );
    const workflow = Str.toLowerCase(
      await files.read(`${import.meta.dirname}/../../../.github/workflows/cli-release.yml`),
    );
    expect(workflow).toContain(`git@github.com:${owner}/homebrew-${tap}.git`);
    expect(workflow).toContain(`formula/${formula}.rb`);
  });
});
