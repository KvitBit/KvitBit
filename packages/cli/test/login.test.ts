import { describe, expect, test } from "bun:test";
import { CLI_EXIT_CODE } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { API_KEY, files, id, runCli, WORKSPACE } from "./harness";

const parseJson = (raw: string) =>
  Effect.runSync(Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(raw));

const KEY_ID = id(42);

const whoami = () => ({
  workspaceId: WORKSPACE,
  workspaceName: "Alfa s.r.o.",
  keyId: KEY_ID,
  keyName: "CI key",
  scopes: ["documents:read"],
});
const AUTHORIZE_URL = "https://kvitbit.com/cli/authorize?token=secret-url-token";

describe("kvitbit login & logout", () => {
  test("browser secret-URL flow starts, polls until approved, and saves mode-0600 config", async () => {
    const out = await runCli(["login", "--no-browser", "--name", "filip-laptop"], {
      replies: [
        {
          status: 200,
          body: {
            authorizeUrl: AUTHORIZE_URL,
            pollToken: "poll-secret-1",
            expiresAt: "2026-12-07T23:30:00.000Z",
            pollIntervalMs: 1,
          },
        },
        { status: 200, body: { _tag: "Pending" } },
        {
          status: 200,
          body: {
            _tag: "Approved",
            apiKey: API_KEY,
            workspaceId: WORKSPACE,
            workspaceName: "Alfa s.r.o.",
            keyId: KEY_ID,
            keyName: "CLI (filip-laptop)",
            access: "read_write",
            scopes: ["documents:read", "documents:write"],
          },
        },
      ],
    });

    expect(out.code).toBe(CLI_EXIT_CODE.ok);
    expect(out.stdout).toContain(AUTHORIZE_URL);
    expect(out.stdout).toContain("Alfa s.r.o.");
    expect(out.stdout).toContain(WORKSPACE);
    expect(out.requests).toHaveLength(3);
    expect(out.requests[0]?.url.pathname).toBe("/api/v1/cli-auth/start");
    expect(out.requests[0]?.body).toEqual({ deviceName: "filip-laptop" });
    expect(out.requests[1]?.url.pathname).toBe("/api/v1/cli-auth/poll");
    expect(out.requests[1]?.body).toEqual({ pollToken: "poll-secret-1" });

    const file = files.configFile(out.configDir);
    expect(await files.mode(file)).toBe(0o600);
    expect(parseJson(await files.read(file))).toEqual({
      credential: { _tag: "Config", apiKey: API_KEY, workspaceId: WORKSPACE },
    });
  });

  test("--json keeps stdout strictly JSON while printing the secret URL on stderr", async () => {
    const out = await runCli(["login", "--no-browser", "--json"], {
      replies: [
        {
          status: 200,
          body: {
            authorizeUrl: AUTHORIZE_URL,
            pollToken: "poll-secret-2",
            expiresAt: "2026-12-07T23:30:00.000Z",
            pollIntervalMs: 1,
          },
        },
        {
          status: 200,
          body: {
            _tag: "Approved",
            apiKey: API_KEY,
            workspaceId: WORKSPACE,
            workspaceName: "Alfa s.r.o.",
            keyId: KEY_ID,
            keyName: "Kvitbit CLI",
            access: "read",
            scopes: ["documents:read"],
          },
        },
      ],
    });

    expect(out.code).toBe(CLI_EXIT_CODE.ok);
    expect(out.stderr).toContain(AUTHORIZE_URL);
    expect(out.json).toEqual({
      path: files.configFile(out.configDir),
      storage: "config",
      workspaceId: WORKSPACE,
      workspaceName: "Alfa s.r.o.",
      keyName: "Kvitbit CLI",
      baseUrl: "https://kvitbit.com",
    });
  });

  test("denied and expired browser flows exit with code 3", async () => {
    const denied = await runCli(["login", "--no-browser"], {
      replies: [
        {
          status: 200,
          body: {
            authorizeUrl: AUTHORIZE_URL,
            pollToken: "poll-denied",
            expiresAt: "2026-12-07T23:30:00.000Z",
            pollIntervalMs: 1,
          },
        },
        { status: 200, body: { _tag: "Denied" } },
      ],
    });
    expect(denied.code).toBe(CLI_EXIT_CODE.auth);
    expect(denied.stderr).toContain("denied");

    const expired = await runCli(["login", "--no-browser"], {
      replies: [
        {
          status: 200,
          body: {
            authorizeUrl: AUTHORIZE_URL,
            pollToken: "poll-expired",
            expiresAt: "2026-12-07T23:30:00.000Z",
            pollIntervalMs: 1,
          },
        },
        { status: 200, body: { _tag: "Expired" } },
      ],
    });
    expect(expired.code).toBe(CLI_EXIT_CODE.auth);
    expect(expired.stderr).toContain("expired");
  });

  test("non-interactive --api-key-stdin verifies the key and auto-detects workspace", async () => {
    const out = await runCli(["login", "--api-key-stdin", "--base-url", "http://localhost:8080"], {
      stdin: `${API_KEY}\n`,
      replies: [
        {
          status: 200,
          body: {
            workspaceId: WORKSPACE,
            workspaceName: "Sandbox s.r.o.",
            keyId: KEY_ID,
            keyName: "CI Deploy",
            scopes: ["documents:read"],
          },
        },
      ],
    });

    expect(out.code).toBe(CLI_EXIT_CODE.ok);
    expect(out.requests[0]?.url.href).toBe("http://localhost:8080/api/v1/cli-auth/whoami");
    expect(out.requests[0]?.headers).toMatchObject({ authorization: `Bearer ${API_KEY}` });
    const file = files.configFile(out.configDir);
    expect(parseJson(await files.read(file))).toEqual({
      credential: { _tag: "Config", apiKey: API_KEY, workspaceId: WORKSPACE },
      baseUrl: "http://localhost:8080",
    });

    // Logout removes the saved config file.
    const loggedOut = await runCli(["logout", "--json"], {
      configDir: out.configDir,
    });
    expect(loggedOut.code).toBe(CLI_EXIT_CODE.ok);
    expect(loggedOut.json).toEqual({ path: file, removed: true });
  });

  test("non-interactive --api-key rejects mismatched --workspace and conflicting flags", async () => {
    const both = await runCli(["login", "--api-key", API_KEY, "--api-key-stdin"]);
    expect(both.code).toBe(CLI_EXIT_CODE.usage);

    const mismatch = await runCli(["login", "--api-key", API_KEY, "--workspace", id(99)], {
      replies: [
        {
          status: 200,
          body: {
            workspaceId: WORKSPACE,
            workspaceName: "Alfa s.r.o.",
            keyId: KEY_ID,
            keyName: "CI",
            scopes: ["documents:read"],
          },
        },
      ],
    });
    expect(mismatch.code).toBe(CLI_EXIT_CODE.usage);
    expect(mismatch.stderr).toContain(WORKSPACE);
  });

  test("stores API key in platform keyring when available, omitting it from config.json", async () => {
    const keyring = new Map<string, string>();
    const out = await runCli(["login", "--no-browser", "--json"], {
      keyring,
      replies: [
        {
          status: 200,
          body: {
            authorizeUrl: AUTHORIZE_URL,
            pollToken: "poll-keyring",
            expiresAt: "2026-12-07T23:30:00.000Z",
            pollIntervalMs: 1,
          },
        },
        {
          status: 200,
          body: {
            _tag: "Approved",
            apiKey: API_KEY,
            workspaceId: WORKSPACE,
            workspaceName: "Alfa s.r.o.",
            keyId: KEY_ID,
            keyName: "CLI (macbook)",
            access: "read_write",
            scopes: ["documents:read", "documents:write"],
          },
        },
      ],
    });

    expect(out.code).toBe(CLI_EXIT_CODE.ok);
    expect(out.json).toMatchObject({ storage: "keychain", workspaceId: WORKSPACE });
    const [account = "", stored] = [...keyring.entries()][0] ?? [];
    expect(account).toStartWith("api-key@https://kvitbit.com#");
    expect(stored).toBe(API_KEY);

    // config.json names the keyring account, never the raw API key.
    const file = files.configFile(out.configDir);
    expect(parseJson(await files.read(file))).toEqual({
      credential: { _tag: "Keychain", account, workspaceId: WORKSPACE },
    });

    // config show reports source "keychain".
    const shown = await runCli(["config", "show", "--json"], {
      configDir: out.configDir,
      keyring,
    });
    expect(shown.code).toBe(CLI_EXIT_CODE.ok);
    expect(shown.json).toMatchObject({
      apiKey: { value: "kvb_****cret", source: "keychain" },
      workspaceId: { value: WORKSPACE, source: "config" },
    });

    // logout clears both the keyring and config.json.
    const loggedOut = await runCli(["logout", "--json"], {
      configDir: out.configDir,
      keyring,
    });
    expect(loggedOut.code).toBe(CLI_EXIT_CODE.ok);
    expect(keyring.size).toBe(0);
    expect(await files.exists(file)).toBe(false);
  });
  test("a failed keyring write removes the stale entry so the config-file key wins", async () => {
    const keyring = new Map<string, string>();
    const first = await runCli(["login", "--api-key-stdin", "--json"], {
      keyring,
      stdin: `${API_KEY}\n`,
      replies: [{ status: 200, body: whoami() }],
    });
    expect(first.code).toBe(CLI_EXIT_CODE.ok);
    expect(keyring.size).toBe(1);

    // A key the keyring guard refuses (whitespace) must not leave the old entry shadowing it.
    const unsafeKey = "kvb_new key";
    const second = await runCli(["login", "--api-key-stdin", "--json"], {
      configDir: first.configDir,
      keyring,
      stdin: `${unsafeKey}\n`,
      replies: [{ status: 200, body: whoami() }],
    });
    expect(second.code).toBe(CLI_EXIT_CODE.ok);
    expect(second.json).toMatchObject({ storage: "config" });
    expect(keyring.size).toBe(0);
    const file = files.configFile(first.configDir);
    expect(parseJson(await files.read(file))).toEqual({
      credential: { _tag: "Config", apiKey: unsafeKey, workspaceId: WORKSPACE },
    });

    const shown = await runCli(["config", "show", "--json"], {
      configDir: first.configDir,
      keyring,
    });
    expect(shown.json).toMatchObject({ apiKey: { source: "config" } });
  });

  test("each login writes its own keyring entry and removes the previous one", async () => {
    const keyring = new Map<string, string>();
    const options = () => ({
      keyring,
      stdin: `${API_KEY}\n`,
      replies: [{ status: 200, body: whoami() }],
    });
    const first = await runCli(["login", "--api-key-stdin", "--json"], options());
    const [firstAccount] = [...keyring.keys()];
    const second = await runCli(["login", "--api-key-stdin", "--json"], {
      ...options(),
      configDir: first.configDir,
    });
    expect(second.json).toMatchObject({ storage: "keychain" });
    const [secondAccount = ""] = [...keyring.keys()];
    expect(keyring.size).toBe(1);
    expect(secondAccount).not.toBe(firstAccount);
    expect(parseJson(await files.read(files.configFile(first.configDir)))).toEqual({
      credential: { _tag: "Keychain", account: secondAccount, workspaceId: WORKSPACE },
    });
  });

  test("config set rotates the key into a new keyring entry and removes the old one", async () => {
    const keyring = new Map<string, string>();
    const first = await runCli(["login", "--api-key-stdin", "--json"], {
      keyring,
      stdin: `${API_KEY}\n`,
      replies: [{ status: 200, body: whoami() }],
    });
    const [firstAccount] = [...keyring.keys()];
    const rotated = "kvb_rotated_key";
    const set = await runCli(["config", "set", "--api-key", rotated], {
      configDir: first.configDir,
      keyring,
    });
    expect(set.code).toBe(CLI_EXIT_CODE.ok);
    expect(keyring.size).toBe(1);
    const [[account, value] = []] = [...keyring.entries()];
    expect(account).not.toBe(firstAccount);
    expect(value).toBe(rotated);
  });

  test("login to the default server drops an older custom base URL; logout keeps settings", async () => {
    const custom = await runCli(
      ["login", "--api-key-stdin", "--json", "--base-url", "https://eu.kvitbit.example"],
      { stdin: `${API_KEY}\n`, replies: [{ status: 200, body: whoami() }] },
    );
    expect(custom.code).toBe(CLI_EXIT_CODE.ok);
    const file = files.configFile(custom.configDir);
    expect(parseJson(await files.read(file))).toMatchObject({
      baseUrl: "https://eu.kvitbit.example",
    });

    const loggedOut = await runCli(["logout", "--json"], { configDir: custom.configDir });
    expect(loggedOut.json).toEqual({ path: file, removed: true });
    expect(parseJson(await files.read(file))).toEqual({ baseUrl: "https://eu.kvitbit.example" });

    const defaults = await runCli(
      ["login", "--api-key-stdin", "--json", "--base-url", "https://kvitbit.com"],
      {
        configDir: custom.configDir,
        stdin: `${API_KEY}\n`,
        replies: [{ status: 200, body: whoami() }],
      },
    );
    expect(defaults.code).toBe(CLI_EXIT_CODE.ok);
    expect(parseJson(await files.read(file))).toEqual({
      credential: { _tag: "Config", apiKey: API_KEY, workspaceId: WORKSPACE },
    });
  });

  test("logout invokes the optional CredentialRevoker seam and always cleans local credentials", async () => {
    const keyring = new Map<string, string>();
    const loggedIn = await runCli(["login", "--api-key-stdin", "--json"], {
      keyring,
      stdin: `${API_KEY}\n`,
      replies: [{ status: 200, body: whoami() }],
    });
    expect(loggedIn.code).toBe(CLI_EXIT_CODE.ok);

    const revokedTargets: Array<{ baseUrl: string; apiKey: string; workspaceId: string }> = [];
    const out = await runCli(["logout", "--json"], {
      configDir: loggedIn.configDir,
      keyring,
      revoker: {
        revoke: (target) =>
          Effect.sync(() => {
            revokedTargets.push(target);
            return "revoked" as const;
          }),
      },
    });
    expect(out.code).toBe(CLI_EXIT_CODE.ok);
    expect(revokedTargets).toEqual([
      { baseUrl: "https://kvitbit.com", apiKey: API_KEY, workspaceId: WORKSPACE },
    ]);
    expect(out.json).toEqual({
      path: files.configFile(loggedIn.configDir),
      removed: true,
      revoked: true,
    });
    expect(keyring.size).toBe(0);
    expect(await files.exists(files.configFile(loggedIn.configDir))).toBe(false);

    // Best-effort revocation failure still removes local config and keyring entries.
    const second = await runCli(["login", "--api-key-stdin", "--json"], {
      keyring,
      stdin: `${API_KEY}\n`,
      replies: [{ status: 200, body: whoami() }],
    });
    const failedRevoke = await runCli(["logout"], {
      configDir: second.configDir,
      keyring,
      revoker: { revoke: () => Effect.succeed("failed") },
    });
    expect(failedRevoke.code).toBe(CLI_EXIT_CODE.ok);
    expect(failedRevoke.stdout).toContain("Signed out locally");
    expect(keyring.size).toBe(0);
    expect(await files.exists(files.configFile(second.configDir))).toBe(false);
  });

  test("logout with CredentialRevokerLive calls POST /api/v1/cli-auth/revoke with bearer API key", async () => {
    const keyring = new Map<string, string>();
    const loggedIn = await runCli(["login", "--api-key-stdin", "--json"], {
      keyring,
      stdin: `${API_KEY}\n`,
      replies: [{ status: 200, body: whoami() }],
    });
    expect(loggedIn.code).toBe(CLI_EXIT_CODE.ok);

    const out = await runCli(["logout", "--json"], {
      configDir: loggedIn.configDir,
      keyring,
      revoker: "live",
      replies: [{ status: 204 }],
    });
    expect(out.code).toBe(CLI_EXIT_CODE.ok);
    expect(out.json).toEqual({
      path: files.configFile(loggedIn.configDir),
      removed: true,
      revoked: true,
    });
    expect(out.requests).toHaveLength(1);
    expect(out.requests[0]?.method).toBe("POST");
    expect(out.requests[0]?.url.pathname).toBe("/api/v1/cli-auth/revoke");
    expect(out.requests[0]?.headers["authorization"]).toBe(`Bearer ${API_KEY}`);
    expect(keyring.size).toBe(0);
    expect(await files.exists(files.configFile(loggedIn.configDir))).toBe(false);

    // Transport error during live revoke falls back cleanly and still removes local credentials.
    const second = await runCli(["login", "--api-key-stdin", "--json"], {
      keyring,
      stdin: `${API_KEY}\n`,
      replies: [{ status: 200, body: whoami() }],
    });
    const offline = await runCli(["logout", "--json"], {
      configDir: second.configDir,
      keyring,
      revoker: "live",
      replies: [{ status: 0, transportError: true }],
    });
    expect(offline.code).toBe(CLI_EXIT_CODE.ok);
    expect(offline.json).toEqual({
      path: files.configFile(second.configDir),
      removed: true,
      revoked: false,
    });
    expect(keyring.size).toBe(0);
  });

  test("rejects an authorize URL that is not an https approval page", async () => {
    for (const authorizeUrl of [
      "file:///etc/passwd",
      "http://kvitbit.com/cli/authorize?token=x",
      "https://kvitbit.com/somewhere-else?token=x",
    ]) {
      const out = await runCli(["login", "--no-browser"], {
        replies: [
          {
            status: 200,
            body: {
              authorizeUrl,
              pollToken: "p",
              expiresAt: "2026-12-07T23:30:00.000Z",
              pollIntervalMs: 1,
            },
          },
        ],
      });
      expect(out.code).toBe(CLI_EXIT_CODE.auth);
      expect(out.stderr).toContain("unexpected sign-in URL");
      expect(out.requests).toHaveLength(1);
    }
  });

  test("polling retries rate limits and network errors instead of failing", async () => {
    const out = await runCli(["login", "--no-browser", "--json"], {
      replies: [
        {
          status: 200,
          body: {
            authorizeUrl: AUTHORIZE_URL,
            pollToken: "poll-retry",
            expiresAt: "2026-12-07T23:30:00.000Z",
            pollIntervalMs: 1,
          },
        },
        { status: 429, body: { _tag: "RateLimited", retryAfterSeconds: 0 } },
        { status: 0, transportError: true },
        {
          status: 200,
          body: {
            _tag: "Approved",
            apiKey: API_KEY,
            workspaceId: WORKSPACE,
            workspaceName: "Alfa s.r.o.",
            keyId: KEY_ID,
            keyName: "CLI",
            access: "read_write",
            scopes: ["documents:read"],
          },
        },
      ],
    });
    expect(out.code).toBe(CLI_EXIT_CODE.ok);
    expect(out.requests).toHaveLength(4);
  });
});
