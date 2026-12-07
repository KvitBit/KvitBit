import { describe, expect, test } from "bun:test";
import { contact } from "./fixtures";
import { authedEnv, type Reply, runCli } from "./harness";

const get = ["contacts", "get", contact.id];

const failWith = async (reply: Reply, json = true) =>
  runCli(json ? [...get, "--json"] : get, { env: authedEnv, replies: [reply] });

describe("exit codes", () => {
  test("0 on success", async () => {
    expect((await failWith({ status: 200, body: contact })).code).toBe(0);
  });

  test.each([
    [
      "401 Unauthorized",
      { status: 401, body: { _tag: "Unauthorized", reason: "invalid" } },
      3,
      {
        code: "Unauthorized",
        message: "Authentication failed: the API key is invalid",
        status: 401,
      },
    ],
    [
      "403 Forbidden",
      { status: 403, body: { _tag: "Forbidden", action: "contact.read" } },
      3,
      { code: "Forbidden", message: "Not allowed: contact.read", status: 403 },
    ],
    [
      "404 NotFound",
      { status: 404, body: { _tag: "NotFound", entity: "Contact", id: contact.id } },
      4,
      { code: "NotFound", message: `Contact ${contact.id} not found`, status: 404 },
    ],
    [
      "404 NotFound without an id",
      { status: 404, body: { _tag: "NotFound", entity: "Contact" } },
      4,
      { code: "NotFound", message: "Contact not found", status: 404 },
    ],
    [
      "409 the endpoint does not declare, read from the error envelope",
      { status: 409, body: { _tag: "Conflict", code: "conflict", message: "Try again." } },
      4,
      { code: "Conflict", message: "Try again.", status: 409 },
    ],
    [
      "503 Unavailable",
      { status: 503, body: { _tag: "Unavailable", dependency: "database" } },
      5,
      { code: "Unavailable", message: "database is unavailable", status: 503 },
    ],
    [
      "500 with an error envelope",
      { status: 500, body: { _tag: "InternalServerError", message: "Something broke." } },
      5,
      { code: "InternalServerError", message: "Something broke.", status: 500 },
    ],
    [
      "502 without a JSON body",
      { status: 502 },
      5,
      { code: "http", message: "Unexpected HTTP 502 response", status: 502 },
    ],
  ] as const)("%s", async (_name, reply, code, error) => {
    const result = await failWith(reply);
    expect(result.code).toBe(code);
    expect(result.stdout).toBe("");
    expect(result.errorJson).toEqual({ error });
  });

  test("409 Conflict declared by update is 4", async () => {
    const result = await runCli(
      ["contacts", "update", contact.id, "--if-match", "1", "--name", "X", "--json"],
      {
        env: authedEnv,
        replies: [{ status: 409, body: { _tag: "Conflict", reason: "duplicate" } }],
      },
    );
    expect(result.code).toBe(4);
    expect(result.errorJson).toEqual({
      error: { code: "Conflict", message: "Conflict: duplicate", status: 409 },
    });
  });

  test("412 PreconditionFailed on update is 4", async () => {
    const result = await runCli(
      ["contacts", "update", contact.id, "--if-match", "3", "--name", "X", "--json"],
      {
        env: authedEnv,
        replies: [{ status: 412, body: { _tag: "PreconditionFailed", currentRevision: 4 } }],
      },
    );
    expect(result.code).toBe(4);
    expect(result.errorJson).toEqual({
      error: {
        code: "PreconditionFailed",
        message: "The record changed; its revision is now 4",
        status: 412,
      },
    });
  });

  test("429 RateLimited from the registry is 5", async () => {
    const result = await runCli(["registry", "lookup", "27074358", "--json"], {
      env: authedEnv,
      replies: [{ status: 429, body: { _tag: "RateLimited", retryAfterSeconds: 30 } }],
    });
    expect(result.code).toBe(5);
    expect(result.errorJson).toEqual({
      error: { code: "RateLimited", message: "Rate limited; retry in 30 s", status: 429 },
    });
  });

  test("422 Invalid is a validation error, 2, listing the issues", async () => {
    const result = await runCli(["registry", "lookup", "12345678", "--json"], {
      env: authedEnv,
      replies: [
        {
          status: 422,
          body: { _tag: "Invalid", issues: [{ path: ["ico"], code: "ico.checksum" }] },
        },
      ],
    });
    expect(result.code).toBe(2);
    expect(result.errorJson).toEqual({
      error: { code: "Invalid", message: "Invalid input: ico: ico.checksum", status: 422 },
    });
  });

  test("428 PreconditionRequired is 4 and names --if-match", async () => {
    const result = await failWith({ status: 428, body: { _tag: "PreconditionRequired" } });
    expect(result.code).toBe(4);
    expect(result.errorJson).toEqual({
      error: {
        code: "PreconditionRequired",
        message:
          "This write needs --if-match with the record's current revision (from the matching get command)",
        status: 428,
      },
    });
  });

  test("2 when the client cannot build the request URL", async () => {
    const result = await failWith({ status: 0, invalidUrl: true });
    expect(result.code).toBe(2);
    expect(result.errorJson).toMatchObject({ error: { code: "invalid_url" } });
  });

  test("--json=true reports errors as JSON and --json=false as text", async () => {
    const on = await runCli(["contacts", "get", "nope", "--json=true"], { env: authedEnv });
    expect(on.errorJson).toMatchObject({ error: { code: "invalid_id" } });
    const off = await runCli(["contacts", "get", "nope", "--json=false"], { env: authedEnv });
    expect(off.errorJson).toBeUndefined();
    expect(off.stderr).toContain("is not a valid id");
  });

  test("5 when the server cannot be reached", async () => {
    const result = await failWith({ status: 0, transportError: true });
    expect(result.code).toBe(5);
    expect(result.errorJson).toMatchObject({ error: { code: "network" } });
  });

  test("1 when a success response does not match the API", async () => {
    const result = await failWith({ status: 200, body: { name: "no revision" } });
    expect(result.code).toBe(1);
    expect(result.errorJson).toMatchObject({ error: { code: "internal" } });
  });

  test("2 for a missing API key or workspace, before any request", async () => {
    const noKey = await runCli([...get, "--json"], {
      env: { KVITBIT_WORKSPACE_ID: authedEnv.KVITBIT_WORKSPACE_ID },
    });
    expect(noKey.code).toBe(2);
    expect(noKey.errorJson).toMatchObject({ error: { code: "missing_api_key" } });
    const noWorkspace = await runCli(get, { env: { KVITBIT_API_KEY: authedEnv.KVITBIT_API_KEY } });
    expect(noWorkspace.code).toBe(2);
    expect(noWorkspace.stderr).toStartWith("Error: No workspace.");
    expect(noWorkspace.requests).toHaveLength(0);
  });

  test("2 for a malformed id or base URL", async () => {
    const badId = await runCli(["contacts", "get", "42", "--json"], { env: authedEnv });
    expect(badId.code).toBe(2);
    expect(badId.errorJson).toMatchObject({ error: { code: "invalid_id" } });
    const badUrl = await runCli([...get, "--base-url", "::nope"], { env: authedEnv });
    expect(badUrl.code).toBe(2);
  });

  test("2 for unknown flags and subcommands; JSON mode keeps stdout empty", async () => {
    const flag = await runCli(["contacts", "list", "--nope", "--json"], { env: authedEnv });
    expect(flag.code).toBe(2);
    expect(flag.stdout).toBe("");
    expect(flag.errorJson).toEqual({
      error: {
        code: "usage",
        message: "Unrecognized flag: --nope in command kvitbit contacts list",
      },
    });

    const sub = await runCli(["contacts", "bogus"], { env: authedEnv });
    expect(sub.code).toBe(2);
    expect(sub.stdout).toContain("USAGE");
    expect(sub.stderr).toContain('Unknown subcommand "bogus"');
  });

  test("a group without a subcommand shows help (0), or a usage error with --json (2)", async () => {
    const text = await runCli(["contacts"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("SUBCOMMANDS");
    const json = await runCli(["contacts", "--json"]);
    expect(json.code).toBe(2);
    expect(json.stdout).toBe("");
    expect(json.errorJson).toMatchObject({ error: { code: "usage" } });
  });

  test("--version and --help exit 0", async () => {
    const version = await runCli(["--version"]);
    expect(version.code).toBe(0);
    expect(version.stdout).toBe("kvitbit v0.1.0");
    const help = await runCli(["documents", "issue", "--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("--input");
  });

  test("text mode prints errors as one line on stderr", async () => {
    const result = await failWith(
      { status: 404, body: { _tag: "NotFound", entity: "Contact", id: contact.id } },
      false,
    );
    expect(result.code).toBe(4);
    expect(result.stderr).toBe(`Error: Contact ${contact.id} not found`);
  });
});
