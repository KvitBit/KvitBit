import { afterEach, describe, expect, it as test } from "bun:test";
import { ContactId, DocumentId, ExpenseId, UserId } from "@kvitbit/domain/contract";
import { COMMANDS } from "@kvitbit/ui-port/commands";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import {
  type RunOutcome,
  type RunRequest,
  SHELL_COMMANDS,
} from "../../src/app/palette/run/contract";
import { RUNNERS, runCommand } from "../../src/app/palette/run/index";
import { exportKey } from "../../src/app/palette/run/workspace";
import { reportExportKey } from "../../src/app/report-export";
import { href } from "../../src/app/routing";
import {
  DOC_ID,
  jsonDocument,
  queuingStore,
  type RecordedWrite,
  sampleProforma,
} from "../documents/fixtures";
import { mockWire } from "../public/wire";
import { DEMO_WORKSPACE, signedIn } from "../support";
import { testRunApi } from "../support/local-store";

const ws = { id: DEMO_WORKSPACE.id, slug: DEMO_WORKSPACE.slug };
const contactId = ContactId.make("0193a000-0000-7000-8000-000000000201");
const expenseId = ExpenseId.make("0193a000-0000-7000-8000-000000000202");
const documentId = DocumentId.make("0193a000-0000-7000-8000-000000000203");
const userId = UserId.make("0193a000-0000-7000-8000-000000000001");
const requestKey = "0193a000-0000-7000-8000-0000000009aa";
const issuedDoc = {
  kind: "document" as const,
  id: DOC_ID,
  revision: null,
  facts: { status: "issued" as const, kind: "proforma" as const, locked: false, settled: false },
};

const request = (over: Partial<RunRequest> & Pick<RunRequest, "id">): RunRequest => ({
  subject: null,
  params: {},
  workspace: ws,
  userId,
  route: { _tag: "Dashboard", ws: ws.slug },
  locale: "en",
  today: "2026-12-08",
  requestKey,
  ...over,
});

const decodePaymentBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      target: Schema.Struct({ document: Schema.String }),
      amount: Schema.Struct({ amount: Schema.String, currency: Schema.String }),
      paidOn: Schema.String,
    }),
  ),
);

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly ifMatch: string | null;
  readonly key: string | null;
  readonly body: string;
}

/** Records every request and answers it with `answer`. */
const wire = (answer: (seen: Seen) => Response) => {
  const seen: Array<Seen> = [];
  const spy = mockWire(async (req) => {
    const entry = {
      method: req.method,
      path: new URL(req.url).pathname,
      ifMatch: req.headers.get("if-match"),
      key: req.headers.get("idempotency-key"),
      body: await req.text(),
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

const run = (req: RunRequest, store: Partial<LocalStoreService> = {}): Promise<RunOutcome> =>
  Effect.runPromise(
    runCommand(req).pipe(
      Effect.provide(testRunApi({ store })),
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

  test("toasts follow all 6 UI locales natively", async () => {
    for (const [locale, expected] of [
      ["cs", "Kontakt archivován"],
      ["en", "Contact archived"],
      ["pl", "Kontakt zarchiwizowany"],
      ["sk", "Kontakt archivovaný"],
      ["uk", "Контакт архівовано"],
      ["vi", "Đã lưu trữ liên hệ"],
    ] as const) {
      answering(() => new Response(null, { status: 204 }));
      const outcome = await run(
        request({
          id: "contact.archive",
          subject: { kind: "contact", id: contactId, archived: false },
          locale,
        }),
      );
      expect(outcome._tag === "Done" ? outcome.toast : null).toBe(expected);
    }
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
          revision: null,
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
        ? Response.json({
            id: expenseId,
            revision: 7,
            status: "complete",
            supplier: null,
            supplierDocumentNumber: null,
            variableSymbol: null,
            issuedOn: null,
            taxableSupplyOn: null,
            dueOn: null,
            currency: "CZK",
            total: "100",
            vat: null,
            totals: null,
            selfAssessed: [],
            fx: null,
            totalCzk: "100",
            deductibility: "full",
            deductibleVat: null,
            deductibleVatCzk: null,
            category: null,
            tags: [],
            note: null,
            attachments: [],
            payment: { settlement: "unpaid", paid: null, payments: 0 },
            createdAt: "2026-12-01T00:00:00Z",
            updatedAt: "2026-12-01T00:00:00Z",
          })
        : new Response(null, { status: 204 }),
    );
    const outcome = await run(
      request({
        id: "expense.remove",
        subject: { kind: "expense", id: expenseId, revision: null },
      }),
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

  test("a revision the user saw goes as If-Match without a read", async () => {
    const seen = answering(() => new Response(null, { status: 204 }));
    await run(
      request({ id: "expense.remove", subject: { kind: "expense", id: expenseId, revision: 4 } }),
    );
    expect(Arr.map(seen, (entry) => entry.method)).toEqual(["DELETE"]);
    expect(seen[0]?.ifMatch).toBe('"4"');
  });

  test("unlock without a reason falls back to the document page", async () => {
    const seen = answering(() => new Response(null, { status: 500 }));
    const outcome = await run(
      request({
        id: "document.unlock",
        subject: {
          kind: "document",
          id: documentId,
          revision: null,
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

  test("record payment sends the document currency, the date and the submission key", async () => {
    const seen = answering((entry) =>
      entry.method === "GET"
        ? jsonDocument(sampleProforma)
        : Response.json(
            {
              payment: {
                id: "0193a000-0000-7000-8000-000000000901",
                revision: 1,
                target: { document: DOC_ID },
                amount: { amount: "1234.5", currency: "CZK" },
                paidOn: "2026-12-01",
                method: "bank_transfer",
                note: null,
                taxDocument: null,
                bankMovementId: null,
                createdAt: "2026-12-01T00:00:00Z",
              },
              settlement: "paid",
              issued: [],
            },
            { status: 201 },
          ),
    );
    const outcome = await run(
      request({
        id: "document.recordPayment",
        subject: issuedDoc,
        params: { amount: "1 234,50", paidOn: "2026-12-01" },
      }),
    );
    const post = seen[1];
    expect(post?.path).toEndWith(`/workspaces/${ws.id}/payments`);
    expect(post?.key).toBe(requestKey);
    const body = Effect.runSync(decodePaymentBody(post?.body ?? ""));
    expect(body).toEqual({
      target: { document: DOC_ID },
      amount: { amount: body.amount.amount, currency: "CZK" },
      paidOn: "2026-12-01",
    });
    expect(Number(body.amount.amount)).toBe(1234.5);
    expect(outcome).toMatchObject({ _tag: "Done", toast: "Payment recorded", refresh: true });
  });

  test("issue sends If-Match from the record and the submission key", async () => {
    const seen = answering(() => jsonDocument(sampleProforma));
    const outcome = await run(
      request({
        id: "document.issue",
        subject: { ...issuedDoc, facts: { ...issuedDoc.facts, status: "draft" } },
      }),
    );
    expect(Arr.map(seen, (entry) => entry.method)).toEqual(["GET", "POST"]);
    expect(seen[1]?.path).toEndWith(`/documents/${DOC_ID}/issue`);
    expect(seen[1]?.ifMatch).toBe('"3"');
    expect(seen[1]?.key).toBe(requestKey);
    expect(outcome).toMatchObject({ _tag: "Done", toast: "Document issued", refresh: true });
  });

  test("an offline discard queues with the record's revision and leaves the draft", async () => {
    answering(() => jsonDocument(sampleProforma));
    const writes: Array<RecordedWrite> = [];
    const outcome = await run(
      request({
        id: "document.discardDraft",
        subject: { ...issuedDoc, facts: { ...issuedDoc.facts, status: "draft" } },
      }),
      queuingStore({ writes }),
    );
    expect(writes).toEqual([
      {
        kind: "documents.discardDraft",
        input: { workspaceId: ws.id, documentId: DOC_ID, expectedRevision: 3 },
      },
    ]);
    expect(outcome).toEqual({
      _tag: "Done",
      toast: "The draft will be discarded once you are back online",
      navigate: href({ _tag: "Documents", ws: ws.slug, query: {} }),
      refresh: false,
      session: false,
    });
  });

  test("an invitation link is checked, then opened on its page without joining", async () => {
    const seen = answering(() =>
      Response.json({
        workspaceName: "Novák Design",
        inviterName: "Jana",
        role: "member",
        email: "a@b.cz",
        status: "pending",
        expiresAt: "2026-12-20T00:00:00Z",
      }),
    );
    const outcome = await run(
      request({
        id: "invitation.accept",
        params: { invitation: "https://app.kvitbit.cz/invite/tok-1" },
      }),
    );
    expect(Arr.map(seen, (entry) => `${entry.method} ${entry.path}`)).toEqual([
      "GET /api/v1/invitations/tok-1",
    ]);
    expect(outcome).toMatchObject({ navigate: href({ _tag: "Invitation", token: "tok-1" }) });
  });

  test("leaving a workspace reloads the session and goes home", async () => {
    const seen = answering(() => new Response(null, { status: 204 }));
    const outcome = await run(request({ id: "workspace.leave" }));
    expect(seen[0]?.path).toEndWith(`/workspaces/${ws.id}/members/me/leave`);
    expect(outcome).toEqual({
      _tag: "Done",
      toast: "You left the workspace",
      navigate: href({ _tag: "Landing" }),
      refresh: false,
      session: true,
    });
  });

  test("a contact gone from its address book says so", async () => {
    answering(() =>
      Response.json({
        outcome: "missing",
        contact: {
          id: contactId,
          roles: ["customer"],
          name: "Novák s.r.o.",
          ico: null,
          dic: null,
          legalForm: null,
          address: { street: null, city: null, postalCode: null, country: "CZ" },
          billingEmails: [],
          phone: null,
          note: null,
          defaults: {},
          registryFetchedAt: null,
          archived: false,
          revision: 2,
        },
      }),
    );
    const outcome = await run(
      request({
        id: "contact.refresh",
        subject: { kind: "contact", id: contactId, archived: false },
      }),
    );
    expect(outcome).toMatchObject({ toast: "The contact is no longer in its address book" });
  });

  test("a push test reports delivery even when another device fails", async () => {
    const device = (n: number) => ({
      id: `0193a000-0000-7000-8000-00000000070${n}`,
      platform: "web_push",
      deviceLabel: `d${n}`,
      lastSeenAt: "2026-12-01T00:00:00Z",
    });
    answering((entry) => {
      if (entry.method === "GET") return Response.json({ devices: [device(1), device(2)] });
      if (Str.includes("0701")(entry.path)) return new Response(null, { status: 500 });
      return Response.json({ sent: true });
    });
    const outcome = await run(request({ id: "pushDevice.sendTest" }));
    expect(outcome).toMatchObject({ _tag: "Done", toast: "Test notification sent" });
  });

  test("without a clipboard a new share link opens the share tab", async () => {
    answering(() => Response.json({ url: "https://app.kvitbit.cz/i/abc" }));
    const outcome = await run(request({ id: "document.share", subject: issuedDoc }));
    expect(outcome).toMatchObject({
      toast: "Share link created",
      navigate: href({ _tag: "Document", ws: ws.slug, id: DOC_ID, tab: "share" }),
    });
  });

  test("report.fxRate formats the CNB fixing date for the active locale", async () => {
    answering(() =>
      Response.json({
        currency: "EUR",
        quantity: 1,
        rate: "25.2",
        fixingDate: "2026-12-07",
        source: "cnb",
      }),
    );
    const enOutcome = await run(
      request({ id: "report.fxRate", locale: "en", params: { currency: "EUR" } }),
    );
    expect(enOutcome).toMatchObject({
      _tag: "Done",
      toast: "CNB rate 7 Dec 2026: 1 EUR = 25.2 CZK",
    });
    const csOutcome = await run(
      request({ id: "report.fxRate", locale: "cs", params: { currency: "EUR" } }),
    );
    expect(csOutcome).toMatchObject({
      _tag: "Done",
      toast: "Kurz ČNB 7. 12. 2026: 1 EUR = 25,2 CZK",
    });
  });

  test("passkey.add returns Cancelled quietly when the browser prompt is dismissed", async () => {
    answering(() =>
      Response.json({
        challenge: "dGVzdC1jaGFsbGVuZ2U",
        rp: { name: "KvitBit", id: "localhost" },
        user: { id: "dXNlci0x", name: "jana@example.test", displayName: "Jana" },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      }),
    );
    const prevPkc = Object.getOwnPropertyDescriptor(globalThis, "PublicKeyCredential");
    const prevCreds = Object.getOwnPropertyDescriptor(navigator, "credentials");
    Object.defineProperty(globalThis, "PublicKeyCredential", {
      configurable: true,
      value: class FakePublicKeyCredential {},
    });
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: {
        create: () =>
          Promise.reject(new DOMException("The operation was cancelled.", "NotAllowedError")),
      },
    });
    try {
      const outcome = await run(request({ id: "passkey.add" }));
      expect(outcome).toEqual({ _tag: "Cancelled" });
    } finally {
      if (prevPkc !== undefined) Object.defineProperty(globalThis, "PublicKeyCredential", prevPkc);
      else Reflect.deleteProperty(globalThis, "PublicKeyCredential");
      if (prevCreds !== undefined) Object.defineProperty(navigator, "credentials", prevCreds);
      else Reflect.deleteProperty(navigator, "credentials");
    }
  });
});
