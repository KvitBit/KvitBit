import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { API_KEY, authedEnv, files, jsonText, runCli, WORKSPACE } from "./harness";

const { configFile } = files;
const parseJson = (raw: string) =>
  Effect.runSync(Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(raw));
const OTHER_WORKSPACE = "0192f0c4-1b2c-7d3e-8f40-0000000000aa";

describe("config set / show / clear", () => {
  test("set writes a coupled credential, readable by the owner only", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);
    expect(set.code).toBe(0);
    expect(set.stdout).toBe(`Saved ${configFile(set.configDir)}`);
    const file = configFile(set.configDir);
    expect(await files.mode(file)).toBe(0o600);
    expect(await files.mode(`${set.configDir}/kvitbit`)).toBe(0o700);
    expect(parseJson(await files.read(file))).toEqual({
      credential: { _tag: "Config", apiKey: API_KEY, workspaceId: WORKSPACE },
    });

    const more = await runCli(["config", "set", "--base-url", "http://localhost:8080", "--json"], {
      configDir: set.configDir,
    });
    expect(more.json).toEqual({ path: file, saved: ["baseUrl"] });
    expect(parseJson(await files.read(file))).toEqual({
      credential: { _tag: "Config", apiKey: API_KEY, workspaceId: WORKSPACE },
      baseUrl: "http://localhost:8080",
    });
  });

  test("set rejects uncoupled --api-key or --workspace when no stored credential exists", async () => {
    const keyOnly = await runCli(["config", "set", "--api-key", API_KEY, "--json"]);
    expect(keyOnly.code).toBe(2);
    expect(keyOnly.errorJson).toMatchObject({ error: { code: "usage" } });

    const wsOnly = await runCli(["config", "set", "--workspace", WORKSPACE, "--json"]);
    expect(wsOnly.code).toBe(2);
    expect(wsOnly.errorJson).toMatchObject({ error: { code: "usage" } });
  });

  test("set rejects changing --workspace without a new --api-key, and tightens file mode on valid updates", async () => {
    const first = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);
    await files.chmod(configFile(first.configDir), 0o644);
    const mismatch = await runCli(["config", "set", "--workspace", OTHER_WORKSPACE, "--json"], {
      configDir: first.configDir,
    });
    expect(mismatch.code).toBe(2);
    expect(mismatch.errorJson).toMatchObject({ error: { code: "usage" } });

    const updated = await runCli(
      ["config", "set", "--api-key", "kvb_other_key_000000", "--workspace", OTHER_WORKSPACE],
      { configDir: first.configDir },
    );
    expect(updated.code).toBe(0);
    expect(await files.mode(configFile(first.configDir))).toBe(0o600);
    expect(parseJson(await files.read(configFile(first.configDir)))).toEqual({
      credential: { _tag: "Config", apiKey: "kvb_other_key_000000", workspaceId: OTHER_WORKSPACE },
    });
  });

  test("show redacts the API key and names each source", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);
    const shown = await runCli(["config", "show", "--json"], {
      configDir: set.configDir,
      env: { KVITBIT_WORKSPACE_ID: OTHER_WORKSPACE },
    });
    expect(shown.code).toBe(0);
    expect(shown.json).toEqual({
      path: configFile(set.configDir),
      apiKey: { value: "kvb_****cret", source: "config" },
      workspaceId: { value: OTHER_WORKSPACE, source: "env" },
      baseUrl: { value: "https://kvitbit.com", source: "default" },
    });
    expect(shown.stdout).not.toContain("secretsecret");

    const text = await runCli(["config", "show"], { configDir: set.configDir });
    expect(text.stdout).toContain("api key:     kvb_****cret (config)");
    expect(text.stdout).toContain(`workspace:   ${WORKSPACE} (config)`);
    expect(text.stdout).not.toContain("secretsecret");
  });

  test("a short key is fully masked", async () => {
    const shown = await runCli(["config", "show", "--json"], {
      env: { KVITBIT_API_KEY: "kvb_1_2" },
    });
    expect(shown.json).toMatchObject({ apiKey: { value: "kvb_****", source: "env" } });
  });

  test("clear removes the file and reports when there was none", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);
    const cleared = await runCli(["config", "clear", "--json"], { configDir: set.configDir });
    expect(cleared.json).toEqual({ path: configFile(set.configDir), removed: true });
    expect(await files.exists(configFile(set.configDir))).toBe(false);
    const again = await runCli(["config", "clear"], { configDir: set.configDir });
    expect(again.code).toBe(0);
    expect(again.stdout).toBe(`No config file at ${configFile(set.configDir)}`);
  });

  test("set rejects no values, a non-UUID workspace and a bad URL with exit 2", async () => {
    const none = await runCli(["config", "set", "--json"]);
    expect(none.code).toBe(2);
    expect(none.errorJson).toEqual({
      error: {
        code: "usage",
        message: "Pass at least one of --api-key, --api-key-stdin, --workspace or --base-url.",
      },
    });
    expect((await runCli(["config", "set", "--workspace", "acme"])).code).toBe(2);
    expect((await runCli(["config", "set", "--base-url", "not a url"])).code).toBe(2);
    expect((await runCli(["config", "set", "--api-key", "  "])).code).toBe(2);
  });

  test("set takes plain http only for localhost, since the key goes with every request", async () => {
    const remote = await runCli(["config", "set", "--base-url", "http://api.example", "--json"]);
    expect(remote.code).toBe(2);
    expect(remote.errorJson).toEqual({
      error: {
        code: "invalid_base_url",
        message:
          'The base URL "http://api.example" must use https:// (http:// only for localhost).',
      },
    });
    for (const local of ["http://localhost:8080", "http://127.0.0.1:8080", "http://[::1]:8080"]) {
      expect((await runCli(["config", "set", "--base-url", local])).code).toBe(0);
    }
  });

  test("a plain http base URL from the environment fails before any request", async () => {
    const result = await runCli(["contacts", "list", "--json"], {
      env: { ...authedEnv, KVITBIT_BASE_URL: "http://api.example" },
    });
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
  });

  test("--api-key-stdin reads the key from standard input", async () => {
    const result = await runCli(["config", "set", "--api-key-stdin", "--workspace", WORKSPACE], {
      stdin: `${API_KEY}\n`,
    });
    expect(result.code).toBe(0);
    expect(parseJson(await files.read(configFile(result.configDir)))).toEqual({
      credential: { _tag: "Config", apiKey: API_KEY, workspaceId: WORKSPACE },
    });

    const empty = await runCli(["config", "set", "--api-key-stdin", "--workspace", WORKSPACE], {
      stdin: "\n",
    });
    expect(empty.code).toBe(2);
    const both = await runCli(["config", "set", "--api-key-stdin", "--api-key", API_KEY]);
    expect(both.code).toBe(2);
  });

  test("set replaces the file in one step and leaves no temporary file", async () => {
    const first = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);
    await runCli(["config", "set", "--base-url", "https://updated.example"], {
      configDir: first.configDir,
    });
    const entries = await files.list(`${first.configDir}/kvitbit`);
    expect(entries).toEqual(["config.json"]);
    expect(await files.mode(configFile(first.configDir))).toBe(0o600);
  });

  test("reads legacy flat config files (plain and keyring) and migrates them on next write", async () => {
    const plainInit = await runCli(["config", "set", "--base-url", "https://legacy.example"]);
    const plainFile = configFile(plainInit.configDir);
    await files.write(
      plainFile,
      jsonText({ apiKey: API_KEY, workspaceId: WORKSPACE, baseUrl: "https://legacy.example" }),
    );
    const shownPlain = await runCli(["config", "show", "--json"], {
      configDir: plainInit.configDir,
    });
    expect(shownPlain.code).toBe(0);
    expect(shownPlain.json).toEqual({
      path: plainFile,
      apiKey: { value: "kvb_****cret", source: "config" },
      workspaceId: { value: WORKSPACE, source: "config" },
      baseUrl: { value: "https://legacy.example", source: "config" },
    });

    // Updating base URL rewrites the file in the coupled credential format.
    const migrated = await runCli(["config", "set", "--base-url", "https://migrated.example"], {
      configDir: plainInit.configDir,
    });
    expect(migrated.code).toBe(0);
    expect(parseJson(await files.read(plainFile))).toEqual({
      credential: { _tag: "Config", apiKey: API_KEY, workspaceId: WORKSPACE },
      baseUrl: "https://migrated.example",
    });

    const keyring = new Map<string, string>([["api-key@legacy#1", API_KEY]]);
    const keyInit = await runCli(["config", "set", "--base-url", "https://legacy.example"]);
    const keyFile = configFile(keyInit.configDir);
    await files.write(
      keyFile,
      jsonText({ keyringAccount: "api-key@legacy#1", workspaceId: WORKSPACE }),
    );
    const shownKeyring = await runCli(["config", "show", "--json"], {
      configDir: keyInit.configDir,
      keyring,
    });
    expect(shownKeyring.code).toBe(0);
    expect(shownKeyring.json).toMatchObject({
      apiKey: { value: "kvb_****cret", source: "keychain" },
      workspaceId: { value: WORKSPACE, source: "config" },
    });
  });

  test("a corrupt or partial legacy config file is a usage error", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);
    await files.write(configFile(set.configDir), "{not json");
    const shown = await runCli(["config", "show"], { configDir: set.configDir });
    expect(shown.code).toBe(2);
    expect(shown.stderr).toContain("is not valid");

    await files.write(configFile(set.configDir), jsonText({ apiKey: API_KEY }));
    const partial = await runCli(["config", "show"], { configDir: set.configDir });
    expect(partial.code).toBe(2);
    expect(partial.stderr).toContain("is not valid");
  });
});

describe("precedence: flag, then environment, then config file, then default", () => {
  const contactsPage = { status: 200, body: { items: [], nextCursor: null } };

  test("the config file applies when nothing else is set", async () => {
    const set = await runCli([
      "config",
      "set",
      "--api-key",
      "kvb_file_key000000",
      "--workspace",
      WORKSPACE,
      "--base-url",
      "https://file.example",
    ]);
    const listed = await runCli(["contacts", "list"], {
      configDir: set.configDir,
      replies: [contactsPage],
    });
    expect(listed.code).toBe(0);
    const [request] = listed.requests;
    expect(request?.url.origin).toBe("https://file.example");
    expect(request?.url.pathname).toBe(`/api/v1/workspaces/${WORKSPACE}/contacts`);
    expect(request?.headers["authorization"]).toBe("Bearer kvb_file_key000000");
  });

  test("rejects a mismatched --workspace or KVITBIT_WORKSPACE_ID against the stored credential before any request", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);

    const flagMismatch = await runCli(
      ["contacts", "list", "--workspace", OTHER_WORKSPACE, "--json"],
      {
        configDir: set.configDir,
      },
    );
    expect(flagMismatch.code).toBe(2);
    expect(flagMismatch.requests).toHaveLength(0);
    expect(flagMismatch.errorJson).toMatchObject({
      error: { code: "workspace_mismatch" },
    });

    const envMismatch = await runCli(["workspaces", "get", "--json"], {
      configDir: set.configDir,
      env: { KVITBIT_WORKSPACE_ID: OTHER_WORKSPACE },
    });
    expect(envMismatch.code).toBe(2);
    expect(envMismatch.requests).toHaveLength(0);
    expect(envMismatch.errorJson).toMatchObject({
      error: { code: "workspace_mismatch" },
    });

    const argMismatch = await runCli(["workspaces", "get", OTHER_WORKSPACE, "--json"], {
      configDir: set.configDir,
    });
    expect(argMismatch.code).toBe(2);
    expect(argMismatch.requests).toHaveLength(0);
    expect(argMismatch.errorJson).toMatchObject({
      error: { code: "workspace_mismatch" },
    });

    // Passing the same workspace explicitly succeeds.
    const same = await runCli(["contacts", "list", "--workspace", WORKSPACE], {
      configDir: set.configDir,
      replies: [contactsPage],
    });
    expect(same.code).toBe(0);
    expect(same.requests).toHaveLength(1);
  });

  test("an API key override does not inherit the stored credential's workspace", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);
    const overridden = await runCli(["contacts", "list", "--json"], {
      configDir: set.configDir,
      env: { KVITBIT_API_KEY: "kvb_other_env_key000" },
    });
    expect(overridden.code).toBe(2);
    expect(overridden.requests).toHaveLength(0);
    expect(overridden.errorJson).toMatchObject({ error: { code: "missing_workspace" } });
  });

  test("environment beats the config file, and flags beat both", async () => {
    const set = await runCli([
      "config",
      "set",
      "--api-key",
      "kvb_file_key000000",
      "--workspace",
      WORKSPACE,
      "--base-url",
      "https://file.example",
    ]);
    const env = {
      KVITBIT_API_KEY: "kvb_env_key0000000",
      KVITBIT_WORKSPACE_ID: WORKSPACE,
      KVITBIT_BASE_URL: "https://env.example",
    };
    const fromEnv = await runCli(["contacts", "list"], {
      configDir: set.configDir,
      env,
      replies: [contactsPage],
    });
    expect(fromEnv.requests[0]?.url.origin).toBe("https://env.example");
    expect(fromEnv.requests[0]?.headers["authorization"]).toBe("Bearer kvb_env_key0000000");

    const fromFlags = await runCli(
      [
        "--api-key",
        "kvb_flag_key000000",
        "contacts",
        "list",
        "--workspace",
        OTHER_WORKSPACE,
        "--base-url",
        "https://flag.example",
      ],
      { configDir: set.configDir, env, replies: [contactsPage] },
    );
    expect(fromFlags.requests[0]?.url.href).toBe(
      `https://flag.example/api/v1/workspaces/${OTHER_WORKSPACE}/contacts`,
    );
    expect(fromFlags.requests[0]?.headers["authorization"]).toBe("Bearer kvb_flag_key000000");
  });

  test("an empty environment variable counts as unset", async () => {
    const shown = await runCli(["config", "show", "--json"], {
      env: { KVITBIT_BASE_URL: "", KVITBIT_API_KEY: "  " },
    });
    expect(shown.json).toMatchObject({
      apiKey: { value: null, source: null },
      baseUrl: { value: "https://kvitbit.com", source: "default" },
    });
  });

  test("the default base URL is https://kvitbit.com", async () => {
    const listed = await runCli(["contacts", "list"], { env: authedEnv, replies: [contactsPage] });
    expect(listed.requests[0]?.url.origin).toBe("https://kvitbit.com");
  });
});
