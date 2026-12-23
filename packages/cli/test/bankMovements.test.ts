import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import type * as Schema from "effect/Schema";
import {
  bankAccountId,
  bankMovement,
  bankMovementAllocated,
  bankMovementAllocatePayload,
  bankMovementSummary,
} from "./fixtures";
import { authedEnv, files, jsonText, runCli, WORKSPACE } from "./harness";

const base = `https://kvitbit.com/api/v1/workspaces/${WORKSPACE}/bank-movements`;
const ok = (body: Parameters<typeof JSON.stringify>[0]) => ({ status: 200, body });
const page = (items: ReadonlyArray<Schema.Json>, nextCursor: string | null = null) =>
  ok({ items, nextCursor });

describe("bank-movements", () => {
  test("list passes filters and paging, and prints a summary row per movement", async () => {
    const result = await runCli(
      [
        "bank-movements",
        "list",
        "--status",
        "unmatched",
        "--direction",
        "in",
        "--bank-account",
        bankAccountId,
        "--search",
        "20260001",
        "--cursor",
        "prev-1",
        "--limit",
        "25",
      ],
      { env: authedEnv, replies: [page([bankMovementSummary], "next-2")] },
    );
    expect(result.code).toBe(0);
    const url = result.requests[0]?.url;
    expect(url?.pathname).toBe(`/api/v1/workspaces/${WORKSPACE}/bank-movements`);
    expect(url?.searchParams.get("status")).toBe("unmatched");
    expect(url?.searchParams.get("direction")).toBe("in");
    expect(url?.searchParams.get("bankAccountId")).toBe(bankAccountId);
    expect(url?.searchParams.get("search")).toBe("20260001");
    expect(url?.searchParams.get("cursor")).toBe("prev-1");
    expect(url?.searchParams.get("limit")).toBe("25");
    expect(result.stdout).toBe(
      `${bankMovementSummary.id}  2026-12-10  in  1210 CZK  unmatched  20260001  Acme s.r.o.\nMore results: --cursor next-2`,
    );
  });

  test("list --json prints the page as sent, and empty text list says No results.", async () => {
    const json = await runCli(["bank-movements", "list", "--json"], {
      env: authedEnv,
      replies: [page([bankMovementSummary])],
    });
    expect(json.code).toBe(0);
    expect(json.json).toEqual({ items: [bankMovementSummary], nextCursor: null });

    const empty = await runCli(["bank-movements", "list"], {
      env: authedEnv,
      replies: [page([])],
    });
    expect(empty.code).toBe(0);
    expect(empty.stdout).toBe("No results.");
  });

  test("list rejects invalid status, direction, bank-account, and limit before any request", async () => {
    const badCalls = [
      ["bank-movements", "list", "--status", "settled"],
      ["bank-movements", "list", "--direction", "both"],
      ["bank-movements", "list", "--bank-account", "not-a-uuid"],
      ["bank-movements", "list", "--limit", "0"],
      ["bank-movements", "list", "--limit", "101"],
    ];
    const results = await Promise.all(
      Arr.map(badCalls, (args) => runCli(args, { env: authedEnv })),
    );
    for (const result of results) {
      expect(result.code).toBe(2);
      expect(result.requests).toHaveLength(0);
    }
  });

  test("get prints text fields and --json wire payload", async () => {
    const text = await runCli(["bank-movements", "get", bankMovement.id], {
      env: authedEnv,
      replies: [ok(bankMovement)],
    });
    expect(text.code).toBe(0);
    expect(text.requests[0]?.method).toBe("GET");
    expect(text.requests[0]?.url.href).toBe(`${base}/${bankMovement.id}`);
    expect(text.stdout).toContain(`id:                  ${bankMovement.id}`);
    expect(text.stdout).toContain("status:              unmatched");
    expect(text.stdout).toContain("variableSymbol:      20260001");
    expect(text.stdout).toContain("revision:            1");

    const json = await runCli(["bank-movements", "get", bankMovement.id, "--json"], {
      env: authedEnv,
      replies: [ok(bankMovement)],
    });
    expect(json.code).toBe(0);
    expect(json.json).toEqual(bankMovement);
  });

  test("get rejects a malformed movement id before any request", async () => {
    const result = await runCli(["bank-movements", "get", "not-a-uuid", "--json"], {
      env: authedEnv,
    });
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
  });

  test("allocate sends If-Match, Idempotency-Key, and JSON payload (inline or @file)", async () => {
    const inline = await runCli(
      [
        "bank-movements",
        "allocate",
        bankMovement.id,
        "--input",
        jsonText(bankMovementAllocatePayload),
        "--if-match",
        "1",
        "--idempotency-key",
        "alloc-0001",
        "--json",
      ],
      { env: authedEnv, replies: [ok(bankMovementAllocated)] },
    );
    expect(inline.code).toBe(0);
    expect(inline.requests[0]?.method).toBe("POST");
    expect(inline.requests[0]?.url.href).toBe(`${base}/${bankMovement.id}/allocate`);
    expect(inline.requests[0]?.headers["if-match"]).toBe('"1"');
    expect(inline.requests[0]?.headers["idempotency-key"]).toBe("alloc-0001");
    expect(inline.requests[0]?.body).toEqual(bankMovementAllocatePayload);
    expect(inline.json).toEqual(bankMovementAllocated);

    const file = `${await files.tempDir()}/alloc.json`;
    await files.write(file, jsonText(bankMovementAllocatePayload));
    const fromFile = await runCli(
      ["bank-movements", "allocate", bankMovement.id, "--input", `@${file}`, "--if-match", '"1"'],
      { env: authedEnv, replies: [ok(bankMovementAllocated)] },
    );
    expect(fromFile.code).toBe(0);
    expect(fromFile.requests[0]?.headers["if-match"]).toBe('"1"');
    expect(fromFile.requests[0]?.headers["idempotency-key"]).toBeUndefined();
    expect(fromFile.requests[0]?.body).toEqual(bankMovementAllocatePayload);
    expect(fromFile.stdout).toContain("status:              matched");
  });

  test("allocate rejects invalid input, missing flags, or bad headers before any request", async () => {
    const badCalls = [
      ["bank-movements", "allocate", bankMovement.id, "--input", '{"allocations":[]}'],
      [
        "bank-movements",
        "allocate",
        bankMovement.id,
        "--input",
        '{"allocations":[]}',
        "--if-match",
        "1",
      ],
      [
        "bank-movements",
        "allocate",
        bankMovement.id,
        "--input",
        jsonText({ ...bankMovementAllocatePayload, unknown: true }),
        "--if-match",
        "1",
      ],
      [
        "bank-movements",
        "allocate",
        bankMovement.id,
        "--input",
        jsonText(bankMovementAllocatePayload),
        "--if-match",
        "W/1",
      ],
      [
        "bank-movements",
        "allocate",
        bankMovement.id,
        "--input",
        jsonText(bankMovementAllocatePayload),
        "--if-match",
        "1",
        "--idempotency-key",
        "short",
      ],
    ];
    const results = await Promise.all(
      Arr.map(badCalls, (args) => runCli(args, { env: authedEnv })),
    );
    for (const result of results) {
      expect(result.code).toBe(2);
      expect(result.requests).toHaveLength(0);
    }
  });

  test("ignore sends If-Match with optional --reason", async () => {
    const ignored = {
      ...bankMovement,
      status: "ignored",
      ignoredAmount: bankMovement.amount,
      remainingAmount: { amount: "0", currency: "CZK" },
      ignoreReason: "Duplicate transfer",
      revision: 2,
    };
    const withReason = await runCli(
      [
        "bank-movements",
        "ignore",
        bankMovement.id,
        "--reason",
        "Duplicate transfer",
        "--if-match",
        "1",
        "--json",
      ],
      { env: authedEnv, replies: [ok(ignored)] },
    );
    expect(withReason.code).toBe(0);
    expect(withReason.requests[0]?.method).toBe("POST");
    expect(withReason.requests[0]?.url.href).toBe(`${base}/${bankMovement.id}/ignore`);
    expect(withReason.requests[0]?.headers["if-match"]).toBe('"1"');
    expect(withReason.requests[0]?.body).toEqual({ reason: "Duplicate transfer" });
    expect(withReason.json).toEqual(ignored);

    const withoutReason = await runCli(
      ["bank-movements", "ignore", bankMovement.id, "--if-match", "1"],
      { env: authedEnv, replies: [ok(ignored)] },
    );
    expect(withoutReason.code).toBe(0);
    expect(withoutReason.requests[0]?.body).toEqual({});
    expect(withoutReason.stdout).toContain("status:              ignored");
  });

  test("ignore-remainder sends If-Match with optional --reason", async () => {
    const closed = {
      ...bankMovementAllocated,
      ignoreReason: "Bank fee difference",
      revision: 3,
    };
    const withReason = await runCli(
      [
        "bank-movements",
        "ignore-remainder",
        bankMovement.id,
        "--reason",
        "Bank fee difference",
        "--if-match",
        "2",
        "--json",
      ],
      { env: authedEnv, replies: [ok(closed)] },
    );
    expect(withReason.code).toBe(0);
    expect(withReason.requests[0]?.method).toBe("POST");
    expect(withReason.requests[0]?.url.href).toBe(`${base}/${bankMovement.id}/ignore-remainder`);
    expect(withReason.requests[0]?.headers["if-match"]).toBe('"2"');
    expect(withReason.requests[0]?.body).toEqual({ reason: "Bank fee difference" });
    expect(withReason.json).toEqual(closed);

    const withoutReason = await runCli(
      ["bank-movements", "ignore-remainder", bankMovement.id, "--if-match", "2"],
      { env: authedEnv, replies: [ok(closed)] },
    );
    expect(withoutReason.code).toBe(0);
    expect(withoutReason.requests[0]?.body).toEqual({});
  });

  test("reopen sends If-Match without a body and prints the reopened movement", async () => {
    const reopened = {
      ...bankMovement,
      reviewReason: "manual_reopen",
      revision: 3,
    };
    const result = await runCli(
      ["bank-movements", "reopen", bankMovement.id, "--if-match", "2", "--json"],
      { env: authedEnv, replies: [ok(reopened)] },
    );
    expect(result.code).toBe(0);
    expect(result.requests[0]?.method).toBe("POST");
    expect(result.requests[0]?.url.href).toBe(`${base}/${bankMovement.id}/reopen`);
    expect(result.requests[0]?.headers["if-match"]).toBe('"2"');
    expect(result.requests[0]?.body).toBeUndefined();
    expect(result.json).toEqual(reopened);

    const text = await runCli(["bank-movements", "reopen", bankMovement.id, "--if-match", "2"], {
      env: authedEnv,
      replies: [ok(reopened)],
    });
    expect(text.code).toBe(0);
    expect(text.stdout).toContain("reviewReason:        manual_reopen");
  });

  test("ignore, ignore-remainder, and reopen require --if-match and surface 412 conflicts", async () => {
    const missing = await Promise.all(
      Arr.map(["ignore", "ignore-remainder", "reopen"], (sub) =>
        runCli(["bank-movements", sub, bankMovement.id], { env: authedEnv }),
      ),
    );
    for (const result of missing) {
      expect(result.code).toBe(2);
      expect(result.requests).toHaveLength(0);
    }

    const stale = await runCli(
      ["bank-movements", "reopen", bankMovement.id, "--if-match", "1", "--json"],
      {
        env: authedEnv,
        replies: [{ status: 412, body: { _tag: "PreconditionFailed", currentRevision: 2 } }],
      },
    );
    expect(stale.code).toBe(4);
    expect(stale.errorJson).toEqual({
      error: {
        code: "PreconditionFailed",
        message: "The record changed; its revision is now 2",
        status: 412,
      },
    });
  });
});
