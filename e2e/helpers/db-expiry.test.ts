import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  DATABASE_URL_ENV,
  expireMagicLink,
  expirePasswordReset,
  expireWorkspaceInvitation,
  invitationTokenHash,
  normalizeDatabaseUrl,
  type QueryRunner,
} from "./db-expiry";

interface Call {
  readonly sql: string;
  readonly params: ReadonlyArray<string>;
}

const recorder = (rows: number): { run: QueryRunner; calls: Call[] } => {
  const calls: Call[] = [];
  return {
    calls,
    run: (sql, params) => {
      calls.push({ sql, params });
      return Promise.resolve(rows);
    },
  };
};

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const NEON_URL =
  "postgresql://owner:secret@ep-quiet-123.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";

describe("expiry statements", () => {
  test("magic link backdates auth.verification by its magic-link identifier", async () => {
    const { run, calls } = recorder(1);
    await expireMagicLink("tok_abc", { run });
    expect(calls).toEqual([
      {
        sql: "UPDATE auth.verification SET expires_at = now() - interval '1 hour' WHERE identifier = $1",
        params: ["magic-link:tok_abc"],
      },
    ]);
  });

  test("password reset backdates auth.verification by its reset-password identifier", async () => {
    const { run, calls } = recorder(1);
    await expirePasswordReset("reset_xyz", { run });
    expect(calls).toEqual([
      {
        sql: "UPDATE auth.verification SET expires_at = now() - interval '1 hour' WHERE identifier = $1",
        params: ["reset-password:reset_xyz"],
      },
    ]);
  });

  test("invitation backdates only a pending row, keyed by the SHA-256 hex of the token", async () => {
    const { run, calls } = recorder(1);
    await expireWorkspaceInvitation("invite-token", { run });
    expect(calls).toEqual([
      {
        sql: "UPDATE public.invitations SET expires_at = now() - interval '1 hour' WHERE token_hash = $1 AND status = 'pending'",
        params: [createHash("sha256").update("invite-token").digest("hex")],
      },
    ]);
  });

  test("every statement is parameterised, so a token is never interpolated into SQL", async () => {
    const { run, calls } = recorder(1);
    const hostile = "x'; DROP TABLE auth.verification; --";
    await expireMagicLink(hostile, { run });
    await expirePasswordReset(hostile, { run });
    await expireWorkspaceInvitation(hostile, { run });
    for (const call of calls) {
      expect(call.sql).not.toContain("DROP");
      expect(call.sql).toContain("= $1");
    }
  });
});

describe("invitationTokenHash", () => {
  test("is lowercase hex SHA-256 of the UTF-8 token", () => {
    expect(invitationTokenHash("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(invitationTokenHash("žluťoučký")).toMatch(HEX_SHA256);
    expect(invitationTokenHash("žluťoučký")).toBe(
      createHash("sha256").update(Buffer.from("žluťoučký", "utf8")).digest("hex"),
    );
  });
});

describe("row-count guard", () => {
  test("fails fast when no row matched, naming what was missed", async () => {
    const { run } = recorder(0);
    await expect(expireMagicLink("nope", { run })).rejects.toThrow(
      "Expected to expire exactly 1 magic link row but updated 0",
    );
    await expect(expirePasswordReset("nope", { run })).rejects.toThrow("password reset row");
    await expect(expireWorkspaceInvitation("nope", { run })).rejects.toThrow(
      "workspace invitation row",
    );
  });

  test("fails when more than one row matched", async () => {
    const { run } = recorder(2);
    await expect(expireMagicLink("dup", { run })).rejects.toThrow("but updated 2");
  });

  test("rejects an empty token before touching the database", async () => {
    const { run, calls } = recorder(1);
    await expect(expireMagicLink("", { run })).rejects.toThrow("token is empty");
    expect(calls).toEqual([]);
  });
});

describe("database URL", () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env[DATABASE_URL_ENV];
  });
  afterEach(() => {
    if (saved === undefined) {
      delete process.env[DATABASE_URL_ENV];
    } else {
      process.env[DATABASE_URL_ENV] = saved;
    }
  });

  test("refuses to run when KVITBIT_E2E_DATABASE_URL is unset or blank", async () => {
    delete process.env[DATABASE_URL_ENV];
    await expect(expireMagicLink("tok")).rejects.toThrow("KVITBIT_E2E_DATABASE_URL is not set");
    process.env[DATABASE_URL_ENV] = "  ";
    await expect(expireWorkspaceInvitation("tok")).rejects.toThrow(
      "KVITBIT_E2E_DATABASE_URL is not set",
    );
    await expect(expirePasswordReset("tok", { databaseUrl: "" })).rejects.toThrow(
      "KVITBIT_E2E_DATABASE_URL is not set",
    );
  });

  test("strips channel_binding and keeps every other parameter", () => {
    const url = new URL(normalizeDatabaseUrl(NEON_URL));
    expect(url.searchParams.has("channel_binding")).toBe(false);
    expect(url.searchParams.get("sslmode")).toBe("require");
    expect(url.username).toBe("owner");
    expect(url.password).toBe("secret");
    expect(url.pathname).toBe("/neondb");
  });

  test("leaves a URL without channel_binding unchanged", () => {
    const plain = "postgresql://u:p@db.example.test:5432/app?sslmode=require";
    expect(normalizeDatabaseUrl(plain)).toBe(plain);
  });
});
