import { describe, expect, test } from "bun:test";
import type * as Schema from "effect/Schema";
import {
  contact,
  document,
  documentInput,
  documentSummary,
  draft,
  expense,
  expenseSummary,
  registryResult,
  workspace,
} from "./fixtures";
import { API_KEY, authedEnv, files, id, jsonText, runCli, WORKSPACE } from "./harness";

const CONTACT_NAME_LINE = /name:\s+Acme s\.r\.o\./;
const CONTACT_ROLES_LINE = /roles:\s+\["customer"\]/;

const base = `https://kvitbit.com/api/v1/workspaces/${WORKSPACE}`;
const ok = (body: Parameters<typeof JSON.stringify>[0]) => ({ status: 200, body });
const created = (body: Parameters<typeof JSON.stringify>[0]) => ({ status: 201, body });
const noContent = { status: 204 };
const page = (items: ReadonlyArray<Schema.Json>, nextCursor: string | null = null) =>
  ok({ items, nextCursor });

describe("every request", () => {
  test("sends the API key as a bearer token and a CLI user agent", async () => {
    const result = await runCli(["contacts", "list"], { env: authedEnv, replies: [page([])] });
    const headers = result.requests[0]?.headers ?? {};
    expect(headers["authorization"]).toBe(`Bearer ${API_KEY}`);
    expect(headers["user-agent"]).toBe("kvitbit-cli/0.1.0");
  });
});

describe("workspaces and registry", () => {
  test("workspaces get uses the configured workspace, or the id given", async () => {
    const own = await runCli(["workspaces", "get", "--json"], {
      env: authedEnv,
      replies: [ok(workspace)],
    });
    expect(own.code).toBe(0);
    expect(own.requests[0]?.url.href).toBe(`${base}`);
    expect(own.json).toEqual(workspace);

    const other = id(99);
    const given = await runCli(["workspaces", "get", other], {
      env: { KVITBIT_API_KEY: API_KEY },
      replies: [ok(workspace)],
    });
    expect(given.requests[0]?.url.pathname).toBe(`/api/v1/workspaces/${other}`);
    expect(given.stdout).toContain("slug:");
    expect(given.stdout).toContain("studio");
  });

  test("registry lookup needs an API key but no workspace", async () => {
    const result = await runCli(["registry", "lookup", "27074358", "--json"], {
      env: { KVITBIT_API_KEY: API_KEY },
      replies: [ok(registryResult)],
    });
    expect(result.code).toBe(0);
    expect(result.requests[0]?.url.href).toBe(
      "https://kvitbit.com/api/v1/registry/companies/27074358",
    );
    expect(result.json).toEqual(registryResult);
  });
});

describe("contacts", () => {
  test("list passes search, kind and paging, and prints a row per contact", async () => {
    const result = await runCli(
      ["contacts", "list", "--search", "acme", "--kind", "supplier", "--limit", "2"],
      { env: authedEnv, replies: [page([contact], "next-1")] },
    );
    expect(result.code).toBe(0);
    const url = result.requests[0]?.url;
    expect(url?.pathname).toBe(`/api/v1/workspaces/${WORKSPACE}/contacts`);
    expect(url?.searchParams.get("text")).toBe("acme");
    expect(url?.searchParams.get("role")).toBe("supplier");
    expect(url?.searchParams.get("limit")).toBe("2");
    expect(result.stdout).toBe(
      `${contact.id}  Acme s.r.o.  27074358\nMore results: --cursor next-1`,
    );
  });

  test("list --json prints the page as sent", async () => {
    const result = await runCli(["contacts", "list", "--json"], {
      env: authedEnv,
      replies: [page([contact])],
    });
    expect(result.json).toEqual({ items: [contact], nextCursor: null });
  });

  test("an empty list says so", async () => {
    const result = await runCli(["contacts", "list"], { env: authedEnv, replies: [page([])] });
    expect(result.stdout).toBe("No results.");
  });

  test("get prints the contact's fields", async () => {
    const result = await runCli(["contacts", "get", contact.id], {
      env: authedEnv,
      replies: [ok(contact)],
    });
    expect(result.requests[0]?.url.href).toBe(`${base}/contacts/${contact.id}`);
    expect(result.stdout).toMatch(CONTACT_NAME_LINE);
    expect(result.stdout).toMatch(CONTACT_ROLES_LINE);
  });

  test("create builds the payload from field flags", async () => {
    const result = await runCli(
      [
        "contacts",
        "create",
        "--name",
        "Acme s.r.o.",
        "--ico",
        "27074358",
        "--email",
        "billing@acme.cz",
        "--city",
        "Praha",
        "--country",
        "CZ",
        "--kind",
        "supplier",
        "--json",
      ],
      { env: authedEnv, replies: [created(contact)] },
    );
    expect(result.code).toBe(0);
    expect(result.requests[0]?.method).toBe("POST");
    expect(result.requests[0]?.url.href).toBe(`${base}/contacts`);
    expect(result.requests[0]?.body).toEqual({
      name: "Acme s.r.o.",
      ico: "27074358",
      roles: ["supplier"],
      billingEmails: ["billing@acme.cz"],
      address: { city: "Praha", country: "CZ" },
    });
    expect(result.json).toEqual(contact);
  });

  test("create lays flags over --input read from a file", async () => {
    const file = `${await files.tempDir()}/contact.json`;
    await files.write(
      file,
      '{"name":"Old","phone":"+420 111","address":{"street":"Main 1","city":"Brno"}}',
    );
    const result = await runCli(
      ["contacts", "create", "--input", `@${file}`, "--name", "New", "--city", "Praha"],
      { env: authedEnv, replies: [created(contact)] },
    );
    expect(result.code).toBe(0);
    expect(result.requests[0]?.body).toEqual({
      name: "New",
      phone: "+420 111",
      address: { street: "Main 1", city: "Praha" },
    });
  });

  test("create and update accept repeatable --kind and --email without clobbering --input arrays", async () => {
    const multi = await runCli(
      [
        "contacts",
        "create",
        "--name",
        "Dual Co",
        "--kind",
        "customer",
        "--kind",
        "supplier",
        "--kind",
        "customer",
        "--email",
        "first@dual.cz",
        "--email",
        "second@dual.cz",
        "--email",
        "first@dual.cz",
      ],
      { env: authedEnv, replies: [created(contact)] },
    );
    expect(multi.code).toBe(0);
    expect(multi.requests[0]?.body).toEqual({
      name: "Dual Co",
      roles: ["customer", "supplier"],
      billingEmails: ["first@dual.cz", "second@dual.cz"],
    });

    const merged = await runCli(
      [
        "contacts",
        "update",
        contact.id,
        "--if-match",
        "4",
        "--input",
        '{"roles":["customer"],"billingEmails":["old@acme.cz"]}',
        "--kind",
        "supplier",
        "--email",
        "new@acme.cz",
      ],
      { env: authedEnv, replies: [ok(contact)] },
    );
    expect(merged.code).toBe(0);
    expect(merged.requests[0]?.body).toEqual({
      roles: ["customer", "supplier"],
      billingEmails: ["old@acme.cz", "new@acme.cz"],
    });

    const badArray = await runCli(
      [
        "contacts",
        "create",
        "--input",
        '{"name":"Bad","billingEmails":"not-an-array"}',
        "--email",
        "a@acme.cz",
        "--json",
      ],
      { env: authedEnv },
    );
    expect(badArray.code).toBe(2);
    expect(badArray.requests).toHaveLength(0);
  });

  test("create rejects --input that is not a JSON object, before any request", async () => {
    const result = await runCli(["contacts", "create", "--input", "[1]", "--json"], {
      env: authedEnv,
    });
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
    expect(result.errorJson).toEqual({
      error: { code: "usage", message: "--input must be a JSON object." },
    });
  });

  test("from-ico rejects an empty IČO before any request", async () => {
    const result = await runCli(["contacts", "from-ico", ""], { env: authedEnv });
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
  });

  test("list checks --limit against the API's bounds before any request", async () => {
    for (const limit of ["0", "101"]) {
      const result = await runCli(["contacts", "list", "--limit", limit], { env: authedEnv });
      expect(result.code).toBe(2);
      expect(result.requests).toHaveLength(0);
    }
  });

  test("from-ico posts the IČO and role", async () => {
    const result = await runCli(["contacts", "from-ico", "27074358", "--kind", "customer"], {
      env: authedEnv,
      replies: [ok(contact)],
    });
    expect(result.requests[0]?.url.href).toBe(`${base}/contacts/from-ico`);
    expect(result.requests[0]?.body).toEqual({ ico: "27074358", role: "customer" });
  });

  test("update sends If-Match as a strong entity tag", async () => {
    const result = await runCli(
      ["contacts", "update", contact.id, "--if-match", "4", "--phone", "+420 222"],
      { env: authedEnv, replies: [ok(contact)] },
    );
    expect(result.code).toBe(0);
    expect(result.requests[0]?.method).toBe("PUT");
    expect(result.requests[0]?.headers["if-match"]).toBe('"4"');
    expect(result.requests[0]?.body).toEqual({ phone: "+420 222" });
  });

  test("update rejects a malformed --if-match", async () => {
    const result = await runCli(["contacts", "update", contact.id, "--if-match", "W/x"], {
      env: authedEnv,
    });
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
  });

  test("archive confirms in text and JSON", async () => {
    const text = await runCli(["contacts", "archive", contact.id], {
      env: authedEnv,
      replies: [noContent],
    });
    expect(text.requests[0]?.url.href).toBe(`${base}/contacts/${contact.id}/archive`);
    expect(text.stdout).toBe(`Archived contact ${contact.id}`);
    const json = await runCli(["contacts", "archive", contact.id, "--json"], {
      env: authedEnv,
      replies: [noContent],
    });
    expect(json.json).toEqual({ id: contact.id, archived: true });
  });
});

describe("documents", () => {
  test("list decodes its filters into the query string", async () => {
    const result = await runCli(
      ["documents", "list", "--kind", "invoice", "--status", "issued", "--from", "2026-01-01"],
      { env: authedEnv, replies: [page([documentSummary])] },
    );
    expect(result.code).toBe(0);
    const params = result.requests[0]?.url.searchParams;
    expect(params?.get("kind")).toBe("invoice");
    expect(params?.get("status")).toBe("issued");
    expect(params?.get("from")).toBe("2026-01-01");
    expect(result.stdout).toBe(
      `${document.id}  2026-0001  issued  invoice  2026-11-23  2026-12-07`,
    );
  });

  test("list rejects an unknown kind before any request", async () => {
    const result = await runCli(["documents", "list", "--kind", "receipt"], { env: authedEnv });
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
  });

  test("get prints the document as sent with --json", async () => {
    const result = await runCli(["documents", "get", document.id, "--json"], {
      env: authedEnv,
      replies: [ok(document)],
    });
    expect(result.requests[0]?.url.href).toBe(`${base}/documents/${document.id}`);
    expect(result.json).toEqual(document);
  });

  test("create posts a draft", async () => {
    const result = await runCli(
      ["documents", "create", "--input", jsonText(documentInput), "--json"],
      { env: authedEnv, replies: [created(draft)] },
    );
    expect(result.code).toBe(0);
    expect(result.requests[0]?.method).toBe("POST");
    expect(result.requests[0]?.url.href).toBe(`${base}/documents`);
    expect(result.requests[0]?.body).toEqual(documentInput);
    expect(result.json).toEqual(draft);
  });

  test("create rejects fields the API does not know, before any request", async () => {
    const result = await runCli(
      ["documents", "create", "--input", jsonText({ ...documentInput, colour: "red" }), "--json"],
      { env: authedEnv },
    );
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
  });

  test("create rejects input that does not match the API", async () => {
    const result = await runCli(["documents", "create", "--input", '{"kind":"invoice"}'], {
      env: authedEnv,
    });
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
    expect(result.stderr).toStartWith("Error: The input does not match the API");
  });

  test("issue <id> issues the draft at the revision given", async () => {
    const result = await runCli(
      ["documents", "issue", draft.id, "--if-match", "2", "--idempotency-key", "issue-0001"],
      { env: authedEnv, replies: [ok(document)] },
    );
    expect(result.code).toBe(0);
    expect(result.requests[0]?.url.href).toBe(`${base}/documents/${draft.id}/issue`);
    expect(result.requests[0]?.headers["if-match"]).toBe('"2"');
    expect(result.requests[0]?.headers["idempotency-key"]).toBe("issue-0001");
    expect(result.requests[0]?.body).toEqual({});
  });

  test("issue <id> without --if-match fails before any request", async () => {
    const result = await runCli(["documents", "issue", draft.id, "--json"], { env: authedEnv });
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
    expect(result.errorJson).toEqual({
      error: {
        code: "usage",
        message:
          "Issuing a draft needs --if-match with its revision. Read it with `kvitbit documents get <id>`.",
      },
    });
  });

  test("issue --input takes no --if-match", async () => {
    const result = await runCli(
      ["documents", "issue", "--input", jsonText(documentInput), "--if-match", "1"],
      { env: authedEnv },
    );
    expect(result.code).toBe(2);
    expect(result.requests).toHaveLength(0);
  });

  test("issue --input accepts a bare document or a strict { input, send } envelope without guessing", async () => {
    const bare = await runCli(["documents", "issue", "--input", jsonText(documentInput)], {
      env: authedEnv,
      replies: [created(document)],
    });
    expect(bare.code).toBe(0);
    expect(bare.requests[0]?.url.href).toBe(`${base}/documents/issue`);
    expect(bare.requests[0]?.body).toEqual({ input: documentInput });

    const wrapped = await runCli(
      [
        "documents",
        "issue",
        "--input",
        jsonText({ input: documentInput, send: { to: ["billing@acme.cz"] } }),
      ],
      { env: authedEnv, replies: [created(document)] },
    );
    expect(wrapped.code).toBe(0);
    expect(wrapped.requests[0]?.body).toEqual({
      input: documentInput,
      send: { to: ["billing@acme.cz"] },
    });

    const excess = await runCli(
      ["documents", "issue", "--input", jsonText({ input: documentInput, unknownField: true })],
      { env: authedEnv },
    );
    expect(excess.code).toBe(2);
    expect(excess.requests).toHaveLength(0);
  });

  test("issue <id> validates draft id and --if-match before requiring session credentials", async () => {
    const missingIfMatch = await runCli(["documents", "issue", draft.id, "--json"]);
    expect(missingIfMatch.code).toBe(2);
    expect(missingIfMatch.errorJson).toEqual({
      error: {
        code: "usage",
        message:
          "Issuing a draft needs --if-match with its revision. Read it with `kvitbit documents get <id>`.",
      },
    });
  });

  test("issue without an id or --input is a usage error", async () => {
    const result = await runCli(["documents", "issue", "--json"], { env: authedEnv });
    expect(result.code).toBe(2);
    expect(result.errorJson).toEqual({
      error: { code: "usage", message: "Pass a draft id, or --input with the document to issue." },
    });
  });
});

describe("expenses", () => {
  test("list passes --incomplete", async () => {
    const result = await runCli(["expenses", "list", "--incomplete"], {
      env: authedEnv,
      replies: [page([expenseSummary])],
    });
    expect(result.requests[0]?.url.searchParams.get("incomplete")).toBe("true");
    expect(result.stdout).toBe(`${expense.id}  incomplete  -  -`);
  });

  test("get, create and update", async () => {
    const got = await runCli(["expenses", "get", expense.id, "--json"], {
      env: authedEnv,
      replies: [ok(expense)],
    });
    expect(got.requests[0]?.url.href).toBe(`${base}/expenses/${expense.id}`);
    expect(got.json).toEqual(expense);

    const made = await runCli(
      ["expenses", "create", "--input", '{"supplier":{"manual":{"name":"Hosting Co"}}}'],
      {
        env: authedEnv,
        replies: [created(expense)],
      },
    );
    expect(made.requests[0]?.method).toBe("POST");
    expect(made.requests[0]?.body).toEqual({ supplier: { manual: { name: "Hosting Co" } } });

    const edited = await runCli(
      ["expenses", "update", expense.id, "--input", '{"status":"complete"}', "--if-match", '"5"'],
      { env: authedEnv, replies: [ok(expense)] },
    );
    expect(edited.requests[0]?.method).toBe("PATCH");
    expect(edited.requests[0]?.headers["if-match"]).toBe('"5"');
    expect(edited.requests[0]?.body).toEqual({ status: "complete" });
  });

  test("delete sends If-Match and confirms", async () => {
    const result = await runCli(["expenses", "delete", expense.id, "--if-match", "5", "--json"], {
      env: authedEnv,
      replies: [noContent],
    });
    expect(result.requests[0]?.method).toBe("DELETE");
    expect(result.requests[0]?.headers["if-match"]).toBe('"5"');
    expect(result.json).toEqual({ id: expense.id, deleted: true });
  });

  test("update and delete need --if-match", async () => {
    const update = await runCli(["expenses", "update", expense.id, "--input", "{}"], {
      env: authedEnv,
    });
    const remove = await runCli(["expenses", "delete", expense.id], { env: authedEnv });
    const contactUpdate = await runCli(["contacts", "update", contact.id, "--name", "X"], {
      env: authedEnv,
    });
    for (const result of [update, remove, contactUpdate]) {
      expect(result.code).toBe(2);
      expect(result.requests).toHaveLength(0);
    }
  });

  test("create sends --idempotency-key and rejects a malformed one", async () => {
    const made = await runCli(
      [
        "expenses",
        "create",
        "--input",
        '{"supplier":{"manual":{"name":"Hosting Co"}}}',
        "--idempotency-key",
        "exp-0001",
      ],
      { env: authedEnv, replies: [created(expense)] },
    );
    expect(made.requests[0]?.headers["idempotency-key"]).toBe("exp-0001");
    const bad = await runCli(
      [
        "expenses",
        "create",
        "--input",
        '{"supplier":{"manual":{"name":"Hosting Co"}}}',
        "--idempotency-key",
        "short",
      ],
      { env: authedEnv },
    );
    expect(bad.code).toBe(2);
    expect(bad.requests).toHaveLength(0);
  });
});
