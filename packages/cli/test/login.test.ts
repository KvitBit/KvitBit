import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ExitCode } from "../src/errors";
import { API_KEY, files, id, runCli, WORKSPACE } from "./harness";

const parseJson = (raw: string) =>
  Effect.runSync(Schema.decodeEffect(Schema.fromJsonString(Schema.Json))(raw));

const KEY_ID = id(42);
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

    expect(out.code).toBe(ExitCode.ok);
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
      apiKey: API_KEY,
      workspaceId: WORKSPACE,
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

    expect(out.code).toBe(ExitCode.ok);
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
    expect(denied.code).toBe(ExitCode.auth);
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
    expect(expired.code).toBe(ExitCode.auth);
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

    expect(out.code).toBe(ExitCode.ok);
    expect(out.requests[0]?.url.href).toBe("http://localhost:8080/api/v1/cli-auth/whoami");
    expect(out.requests[0]?.headers).toMatchObject({ authorization: `Bearer ${API_KEY}` });
    const file = files.configFile(out.configDir);
    expect(parseJson(await files.read(file))).toEqual({
      apiKey: API_KEY,
      workspaceId: WORKSPACE,
      baseUrl: "http://localhost:8080",
    });

    // Logout removes the saved config file.
    const loggedOut = await runCli(["logout", "--json"], {
      configDir: out.configDir,
    });
    expect(loggedOut.code).toBe(ExitCode.ok);
    expect(loggedOut.json).toEqual({ path: file, removed: true });
  });

  test("non-interactive --api-key rejects mismatched --workspace and conflicting flags", async () => {
    const both = await runCli(["login", "--api-key", API_KEY, "--api-key-stdin"]);
    expect(both.code).toBe(ExitCode.usage);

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
    expect(mismatch.code).toBe(ExitCode.usage);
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

    expect(out.code).toBe(ExitCode.ok);
    expect(out.json).toMatchObject({ storage: "keychain", workspaceId: WORKSPACE });
    expect(keyring.get("api-key")).toBe(API_KEY);

    // config.json contains only workspaceId, never the raw API key.
    const file = files.configFile(out.configDir);
    expect(parseJson(await files.read(file))).toEqual({ workspaceId: WORKSPACE });

    // config show reports source "keychain".
    const shown = await runCli(["config", "show", "--json"], {
      configDir: out.configDir,
      keyring,
    });
    expect(shown.code).toBe(ExitCode.ok);
    expect(shown.json).toMatchObject({
      apiKey: { value: "kvb_****cret", source: "keychain" },
      workspaceId: { value: WORKSPACE, source: "config" },
    });

    // logout clears both the keyring and config.json.
    const loggedOut = await runCli(["logout", "--json"], {
      configDir: out.configDir,
      keyring,
    });
    expect(loggedOut.code).toBe(ExitCode.ok);
    expect(keyring.size).toBe(0);
    expect(await files.exists(file)).toBe(false);
  });
});
