import { describe, expect, test } from "bun:test";
import { API_KEY, authedEnv, files, runCli, WORKSPACE } from "./harness";

const { configFile } = files;

describe("config set / show / clear", () => {
  test("set writes only the given values, readable by the owner only", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY, "--workspace", WORKSPACE]);
    expect(set.code).toBe(0);
    expect(set.stdout).toBe(`Saved ${configFile(set.configDir)}`);
    const file = configFile(set.configDir);
    expect(await files.mode(file)).toBe(0o600);
    expect(await files.mode(`${set.configDir}/kvitbit`)).toBe(0o700);
    expect(await files.read(file)).toBe(
      `{\n  "apiKey": "${API_KEY}",\n  "workspaceId": "${WORKSPACE}"\n}\n`,
    );

    const more = await runCli(["config", "set", "--base-url", "http://localhost:8080", "--json"], {
      configDir: set.configDir,
    });
    expect(more.json).toEqual({ path: file, saved: ["baseUrl"] });
    const text = await files.read(file);
    expect(text).toContain(`"apiKey": "${API_KEY}"`);
    expect(text).toContain('"baseUrl": "http://localhost:8080"');
  });

  test("set tightens a config file that was readable by others", async () => {
    const first = await runCli(["config", "set", "--api-key", API_KEY]);
    await files.chmod(configFile(first.configDir), 0o644);
    await runCli(["config", "set", "--workspace", WORKSPACE], { configDir: first.configDir });
    expect(await files.mode(configFile(first.configDir))).toBe(0o600);
  });

  test("show redacts the API key and names each source", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY]);
    const shown = await runCli(["config", "show", "--json"], {
      configDir: set.configDir,
      env: { KVITBIT_WORKSPACE_ID: WORKSPACE },
    });
    expect(shown.code).toBe(0);
    expect(shown.json).toEqual({
      path: configFile(set.configDir),
      apiKey: { value: "kvb_****cret", source: "config" },
      workspaceId: { value: WORKSPACE, source: "env" },
      baseUrl: { value: "https://kvitbit.com", source: "default" },
    });
    expect(shown.stdout).not.toContain("secretsecret");

    const text = await runCli(["config", "show"], { configDir: set.configDir });
    expect(text.stdout).toContain("api key:     kvb_****cret (config)");
    expect(text.stdout).toContain("workspace:   not set");
    expect(text.stdout).not.toContain("secretsecret");
  });

  test("a short key is fully masked", async () => {
    const shown = await runCli(["config", "show", "--json"], {
      env: { KVITBIT_API_KEY: "kvb_1_2" },
    });
    expect(shown.json).toMatchObject({ apiKey: { value: "kvb_****", source: "env" } });
  });

  test("clear removes the file and reports when there was none", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY]);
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
        message: "Pass at least one of --api-key, --workspace or --base-url.",
      },
    });
    expect((await runCli(["config", "set", "--workspace", "acme"])).code).toBe(2);
    expect((await runCli(["config", "set", "--base-url", "not a url"])).code).toBe(2);
  });

  test("a corrupt config file is a usage error", async () => {
    const set = await runCli(["config", "set", "--api-key", API_KEY]);
    await files.write(configFile(set.configDir), "{not json");
    const shown = await runCli(["config", "show"], { configDir: set.configDir });
    expect(shown.code).toBe(2);
    expect(shown.stderr).toContain("is not valid");
  });
});

describe("precedence: flag, then environment, then config file, then default", () => {
  const contactsPage = { status: 200, body: { items: [], nextCursor: null } };
  const otherWorkspace = "0192f0c4-1b2c-7d3e-8f40-0000000000aa";

  test("the config file applies when nothing else is set", async () => {
    const set = await runCli([
      "config",
      "set",
      "--api-key",
      "kvb_file_key000000",
      "--workspace",
      WORKSPACE,
      "--base-url",
      "http://file.example",
    ]);
    const listed = await runCli(["contacts", "list"], {
      configDir: set.configDir,
      replies: [contactsPage],
    });
    expect(listed.code).toBe(0);
    const [request] = listed.requests;
    expect(request?.url.origin).toBe("http://file.example");
    expect(request?.url.pathname).toBe(`/api/v1/workspaces/${WORKSPACE}/contacts`);
    expect(request?.headers["authorization"]).toBe("Bearer kvb_file_key000000");
  });

  test("environment beats the config file, and flags beat both", async () => {
    const set = await runCli([
      "config",
      "set",
      "--api-key",
      "kvb_file_key000000",
      "--base-url",
      "http://file.example",
    ]);
    const env = {
      KVITBIT_API_KEY: "kvb_env_key0000000",
      KVITBIT_WORKSPACE_ID: WORKSPACE,
      KVITBIT_BASE_URL: "http://env.example",
    };
    const fromEnv = await runCli(["contacts", "list"], {
      configDir: set.configDir,
      env,
      replies: [contactsPage],
    });
    expect(fromEnv.requests[0]?.url.origin).toBe("http://env.example");
    expect(fromEnv.requests[0]?.headers["authorization"]).toBe("Bearer kvb_env_key0000000");

    const fromFlags = await runCli(
      [
        "--api-key",
        "kvb_flag_key000000",
        "contacts",
        "list",
        "--workspace",
        otherWorkspace,
        "--base-url",
        "http://flag.example",
      ],
      { configDir: set.configDir, env, replies: [contactsPage] },
    );
    expect(fromFlags.requests[0]?.url.href).toBe(
      `http://flag.example/api/v1/workspaces/${otherWorkspace}/contacts`,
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
