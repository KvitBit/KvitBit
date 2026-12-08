import { afterEach, describe, expect, it as test } from "bun:test";
import { ContactId, DocumentId, ExpenseId, UserId } from "@kvitbit/domain/contract";
import { COMMANDS } from "@kvitbit/ui-port/commands";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Result from "effect/Result";

import {
  type RunOutcome,
  type RunRequest,
  SHELL_COMMANDS,
} from "../../src/app/palette/run/contract";
import { RUNNERS, runCommand } from "../../src/app/palette/run/index";
import { exportKey } from "../../src/app/palette/run/workspace";
import { reportExportKey } from "../../src/app/report-export";
import { href } from "../../src/app/routing";
import { mockWire } from "../public/wire";
import { DEMO_WORKSPACE, signedIn } from "../support";
import { testRunApi } from "../support/local-store";

const ws = { id: DEMO_WORKSPACE.id, slug: DEMO_WORKSPACE.slug };
const contactId = ContactId.make("0193a000-0000-7000-8000-000000000201");
const expenseId = ExpenseId.make("0193a000-0000-7000-8000-000000000202");
const documentId = DocumentId.make("0193a000-0000-7000-8000-000000000203");
const userId = UserId.make("0193a000-0000-7000-8000-000000000001");

const request = (over: Partial<RunRequest> & Pick<RunRequest, "id">): RunRequest => ({
  subject: null,
  params: {},
  workspace: ws,
  userId,
  route: { _tag: "Dashboard", ws: ws.slug },
  locale: "en",
  today: "2026-12-08",
  ...over,
});

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly ifMatch: string | null;
}

/** Records every request and answers it with `answer`. */
const wire = (answer: (seen: Seen) => Response) => {
  const seen: Array<Seen> = [];
  const spy = mockWire((req) => {
    const entry = {
      method: req.method,
      path: new URL(req.url).pathname,
      ifMatch: req.headers.get("if-match"),
    };
    seen.push(entry);
    return answer(entry);
  });
  return { seen, spy };
};

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

const run = (req: RunRequest): Promise<RunOutcome> =>
  Effect.runPromise(
    runCommand(req).pipe(
      Effect.provide(testRunApi()),
      Effect.provideService(FetchHttpClient.Fetch, globalThis.fetch),
    ),
  );

const answering = (answer: (seen: Seen) => Response) => {
  const recorded = wire(answer);
  restore = () => recorded.spy.mockRestore();
  return recorded.seen;
};

describe("palette runners", () => {
  test("every Run command outside SHELL_COMMANDS has a runner, and no other command has one", () => {
    const runnable = Arr.filterMap(COMMANDS, (spec) =>
      spec.execution._tag === "Run" && !SHELL_COMMANDS.has(spec.id)
        ? Result.succeed(spec.id)
        : Result.failVoid,
    );
    expect(Arr.filter(runnable, (id) => RUNNERS[id] === undefined)).toEqual([]);
    const withRunner = Arr.filterMap(COMMANDS, (spec) =>
      RUNNERS[spec.id] === undefined ? Result.failVoid : Result.succeed(spec.id),
    );
    expect(withRunner).toEqual(runnable);
  });

  test("a shell command has no runner and fails visibly", async () => {
    const seen = answering(() => new Response(null, { status: 500 }));
    const outcome = await run(request({ id: "account.signOut" }));
    expect(outcome._tag).toBe("Failed");
    expect(seen).toEqual([]);
  });

  test("a successful mutation refreshes the page and toasts", async () => {
    const seen = answering(() => new Response(null, { status: 204 }));
    const outcome = await run(
      request({
        id: "contact.archive",
        subject: { kind: "contact", id: contactId, archived: false },
      }),
    );
    expect(outcome).toEqual({
      _tag: "Done",
      toast: "Contact archived",
      navigate: null,
      refresh: true,
      session: false,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.method).not.toBe("GET");
    expect(seen[0]?.path).toContain(`/workspaces/${ws.id}/contacts/${contactId}`);
  });

  test("toasts follow the palette copy locale (sk reads cs)", async () => {
    answering(() => new Response(null, { status: 204 }));
    const outcome = await run(
      request({
        id: "contact.archive",
        subject: { kind: "contact", id: contactId, archived: false },
        locale: "sk",
      }),
    );
    expect(outcome._tag === "Done" ? outcome.toast : null).toBe("Kontakt archivován");
  });

  test("a server failure settles into Failed", async () => {
    answering(() => Response.json({ _tag: "Unexpected" }, { status: 500 }));
    const outcome = await run(
      request({
        id: "contact.archive",
        subject: { kind: "contact", id: contactId, archived: false },
      }),
    );
    expect(outcome._tag).toBe("Failed");
  });

  test("invalid params fail on their field without a network call", async () => {
    const seen = answering(() => new Response(null, { status: 500 }));
    const badEmail = await run(
      request({ id: "member.invite", params: { email: "nope", role: "member" } }),
    );
    expect(badEmail).toMatchObject({
      _tag: "Failed",
      failure: {
        surface: "fields",
        issues: [{ path: "email", text: { key: "issue.form.email_invalid" } }],
      },
    });
    const noRole = await run(
      request({ id: "member.invite", params: { email: "a@b.cz", role: "" } }),
    );
    expect(noRole).toMatchObject({
      failure: { issues: [{ path: "role", text: { key: "issue.form.required" } }] },
    });
    const badAmount = await run(
      request({
        id: "document.recordPayment",
        subject: {
          kind: "document",
          id: documentId,
          facts: { status: "issued", kind: "invoice", locked: false, settled: false },
        },
        params: { amount: "-5", paidOn: "" },
      }),
    );
    expect(badAmount).toMatchObject({ failure: { issues: [{ path: "amount" }] } });
    const badIco = await run(request({ id: "registry.lookup", params: { ico: "1234" } }));
    expect(badIco).toMatchObject({
      failure: { issues: [{ path: "ico", text: { key: "issue.form.ico_format" } }] },
    });
    expect(seen).toEqual([]);
  });

  test("a revision-guarded call reads the record's revision first", async () => {
    const seen = answering((entry) =>
      entry.method === "GET"
        ? Response.json({ id: expenseId, status: "complete", revision: 7 })
        : new Response(null, { status: 204 }),
    );
    const outcome = await run(
      request({ id: "expense.remove", subject: { kind: "expense", id: expenseId } }),
    );
    expect(Arr.map(seen, (entry) => entry.method)).toEqual(["GET", "DELETE"]);
    expect(seen[1]?.path).toContain(`/expenses/${expenseId}`);
    expect(seen[1]?.ifMatch).toBe('"7"');
    expect(outcome).toMatchObject({
      _tag: "Done",
      toast: "Expense deleted",
      navigate: href({ _tag: "Expenses", ws: ws.slug, query: {} }),
      refresh: true,
    });
  });

  test("unlock without a reason falls back to the document page", async () => {
    const seen = answering(() => new Response(null, { status: 500 }));
    const outcome = await run(
      request({
        id: "document.unlock",
        subject: {
          kind: "document",
          id: documentId,
          facts: { status: "issued", kind: "invoice", locked: true, settled: false },
        },
      }),
    );
    expect(outcome).toEqual({
      _tag: "Done",
      toast: null,
      navigate: href({ _tag: "Document", ws: ws.slug, id: documentId, tab: "preview" }),
      refresh: false,
      session: false,
    });
    expect(seen).toEqual([]);
  });

  test("a registry lookup normalizes the IČO and shows the company", async () => {
    const seen = answering(() =>
      Response.json({
        ico: "12345678",
        name: "Novák s.r.o.",
        address: { street: "Dlouhá 1", city: "Praha", postalCode: "110 00", country: "CZ" },
        dic: null,
        legalForm: "s.r.o.",
        registerEntry: null,
        terminatedOn: null,
      }),
    );
    const outcome = await run(request({ id: "registry.lookup", params: { ico: "123 45 678" } }));
    expect(seen[0]?.path).toEndWith("/registry/companies/12345678");
    expect(outcome._tag === "Done" ? outcome.toast : null).toBe(
      "Novák s.r.o., IČO 12345678, Dlouhá 1, 110 00 Praha",
    );
  });

  test("a pasted CLI link resolves to its token and opens the authorize page", async () => {
    const seen = answering(() =>
      Response.json({
        deviceName: "laptop",
        defaultKeyName: "cli",
        expiresAt: "2026-12-08T12:00:00Z",
        workspaces: [],
      }),
    );
    const outcome = await run(
      request({
        id: "cliAuth.authorize",
        params: { code: "https://app.kvitbit.cz/cli/authorize?token=abc123" },
      }),
    );
    expect(seen[0]?.path).toEndWith("/cli-auth/sessions/abc123");
    expect(outcome).toMatchObject({
      _tag: "Done",
      navigate: href({ _tag: "CliAuthorize", token: "abc123" }),
    });
  });

  test("the export key matches the one the Reports page reads", () => {
    if (signedIn._tag !== "SignedIn") throw new Error("expected a signed-in fixture");
    const user = UserId.make(signedIn.user.id);
    expect(exportKey({ userId: user, workspaceId: ws.id })).toBe(
      reportExportKey({ session: signedIn, workspaceId: ws.id }),
    );
  });
});
