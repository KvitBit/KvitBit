import { describe, expect, test } from "bun:test";
import type { DocumentView } from "@kvitbit/domain";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import {
  emptyQuickActionModel,
  QuickActionMessage as Msg,
  updateQuickAction,
} from "../../src/page/documents/quick-actions";
import { ctxFor, WS } from "../support";
import { DOC_ID, jsonDocument, runCommand, sampleProforma, sessionWithRole } from "./fixtures";

const route = { _tag: "Dashboard", ws: WS } as const;
const ctx = ctxFor({ route, locale: "en" });
const invoice: DocumentView = {
  ...sampleProforma,
  kind: "invoice",
  number: "2026-001",
  settlement: "partially_paid",
};
const select = (kind: "payment" | "share") =>
  Msg.Selected({ kind, id: DOC_ID, number: "2026-001" });

describe("Invoice row actions", () => {
  test("copy cannot fall back to a cached link when the server is unreachable", async () => {
    const selected = updateQuickAction(emptyQuickActionModel, select("share"), ctx);
    const policies: Array<string | undefined> = [];
    const failed = await runCommand({
      commands: selected.commands,
      store: {
        get: (request) => {
          policies.push(request.policy);
          return Effect.fail({ _tag: "Offline" });
        },
      },
    });
    expect(policies).toEqual(["serverOnly"]);
    expect(failed._tag).toBe("Failed");
    expect(updateQuickAction(selected.model, failed, ctx).commands).toBeUndefined();
  });

  test("accountants can copy active links but cannot create links or record payments", async () => {
    const readOnly = ctxFor({ route, session: sessionWithRole("accountant") });
    expect(
      updateQuickAction(emptyQuickActionModel, select("payment"), readOnly).commands,
    ).toBeUndefined();
    const selected = updateQuickAction(emptyQuickActionModel, select("share"), readOnly);
    const load = (share: DocumentView["share"]) =>
      runCommand({ commands: selected.commands, fetch: () => jsonDocument({ ...invoice, share }) });
    const missing = updateQuickAction(selected.model, await load(null), readOnly);
    expect(missing.model.action).toBeNull();
    expect(missing.commands).toBeUndefined();
    const active = await load({ url: "https://example.test/i/link", views: 0, lastViewedAt: null });
    const copying = updateQuickAction(selected.model, active, readOnly);
    expect(copying.commands).toHaveLength(1);
    expect(copying.model.action).toBeNull();
  });

  test("a missing share requires confirmation, an active one goes directly to copy", async () => {
    const selected = updateQuickAction(emptyQuickActionModel, select("share"), ctx);
    const load = (share: DocumentView["share"]) =>
      runCommand({ commands: selected.commands, fetch: () => jsonDocument({ ...invoice, share }) });
    const missing = updateQuickAction(selected.model, await load(null), ctx);
    expect(missing.commands).toBeUndefined();
    expect(missing.model.action?.kind).toBe("share");
    expect(updateQuickAction(missing.model, Msg.Closed(), ctx).model).toEqual(
      emptyQuickActionModel,
    );
    const confirmed = updateQuickAction(missing.model, Msg.Confirmed(), ctx);
    const url = "https://example.test/i/new";
    const created = await runCommand({
      commands: confirmed.commands,
      fetch: () => Response.json({ url }),
    });
    expect(created).toEqual(Msg.CreatedShare({ url }));
    const pending = updateQuickAction(confirmed.model, created, ctx);
    expect(pending.commands).toHaveLength(1);
    expect(updateQuickAction(pending.model, Msg.CopiedShare({ ok: true }), ctx).model).toEqual(
      emptyQuickActionModel,
    );
    const active = await load({ url: "https://example.test/i/link", views: 0, lastViewedAt: null });
    const copying = updateQuickAction(selected.model, active, ctx);
    expect(copying.model.action).toBeNull();
    expect(copying.commands).toHaveLength(1);
    expect(updateQuickAction(emptyQuickActionModel, active, ctx).commands).toBeUndefined();
  });

  test("payment requires confirmation, uses the current balance and reuses the key on retry", async () => {
    const selected = updateQuickAction(emptyQuickActionModel, select("payment"), ctx);
    const outstanding = { amount: "123.45", currency: "CZK" };
    const receivablesQueries: Array<string | null> = [];
    const loaded = await runCommand({
      commands: selected.commands,
      fetch: (request) => {
        const url = new URL(request.url);
        if (Str.endsWith("/receivables")(url.pathname)) {
          receivablesQueries.push(url.searchParams.get("contactId"));
          return Response.json({
            report: "receivables",
            period: { from: "2026-01-01", to: "2026-12-31" },
            asOf: "2026-12-01",
            buckets: [
              {
                bucket: "not_due",
                count: 1,
                total: outstanding,
                documents: [
                  {
                    id: DOC_ID,
                    kind: "invoice",
                    number: "2026-0001",
                    contact: { id: invoice.contact.contactId, name: invoice.contact.name },
                    currency: "CZK",
                    dueOn: "2026-12-15",
                    daysOverdue: 0,
                    outstanding,
                    outstandingCzk: outstanding,
                  },
                ],
              },
            ],
            total: outstanding,
            overdue: { total: { amount: "0", currency: "CZK" }, count: 0 },
          });
        }
        return jsonDocument(invoice);
      },
    });
    expect(receivablesQueries).toEqual(["0193a000-0000-7000-8000-000000000201"]);
    const ready = updateQuickAction(selected.model, loaded, ctx);
    expect(ready.commands).toBeUndefined();
    expect(ready.model.action?.kind).toBe("payment");
    if (ctx.workspace === null) throw new Error("Missing test workspace");
    const closed = { ...ctx, workspace: { ...ctx.workspace, closed: true } };
    expect(updateQuickAction(ready.model, Msg.Confirmed(), closed).commands).toBeUndefined();
    const writing = updateQuickAction(ready.model, Msg.Confirmed(), ctx);
    expect(updateQuickAction(writing.model, Msg.Confirmed(), ctx).commands).toBeUndefined();
    const keys: Array<string | null> = [];
    const bodies: unknown[] = [];
    const failWrite = async (request: Request) => {
      keys.push(request.headers.get("idempotency-key"));
      bodies.push(await request.json());
      return new Response(null, { status: 503 });
    };
    const failed = await runCommand({ commands: writing.commands, fetch: failWrite });
    const retry = updateQuickAction(writing.model, failed, ctx);
    const second = updateQuickAction(retry.model, Msg.Confirmed(), ctx);
    await runCommand({ commands: second.commands, fetch: failWrite });
    expect(bodies[0]).toMatchObject({ target: { document: DOC_ID }, amount: outstanding });
    expect(bodies[1]).toEqual(bodies[0]);
    expect(keys[0]).toBeTruthy();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    const success = updateQuickAction(second.model, Msg.PaymentSaved(), ctx);
    expect(success.paymentSaved).toBe(true);
    expect(success.model).toEqual(emptyQuickActionModel);
  });
});
