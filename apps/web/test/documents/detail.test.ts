import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import {
  CurrencyCode,
  DocumentView,
  IsoDate,
  IssuerSnapshot,
  LineView,
  PaymentId,
  type ShareViewEvent,
  ShareViewId,
} from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import { Api } from "@kvitbit/ui-port";
import type { PaymentDraft, PaymentDraftRequest } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Detail from "../../src/page/documents/detail.etsx";
import type { PaymentViewData } from "../../src/page/documents/shared.etsx";
import { ctxFor, renderPath, WS } from "../support";
import {
  DOC_ID,
  jsonDocument,
  queuingStore,
  type RecordedWrite,
  runCommand,
  sampleProforma,
  sessionWithRole,
} from "./fixtures";

const requestKeyPattern = /^[0-9a-f-]{36}$/;

const issueDisabled = /<button(?=[^>]*data-testid="document-issue-submit")[^>]* disabled(?:=| |>)/;

const paymentDisabled =
  /<button(?=[^>]*data-testid="document-payment-submit")[^>]* disabled(?:=| |>)/;

describe("DocumentDetail page (Screen 11)", () => {
  const route: Detail.Route = { _tag: "Document", ws: WS, id: DOC_ID, tab: "preview" };

  const loadedDetail = (
    doc: DocumentView,
    ctx = ctxFor({ route, locale: "en" }),
    payments: ReadonlyArray<PaymentViewData> = [],
    shareViews: ReadonlyArray<ShareViewEvent> | null = [],
  ) => {
    const update = (current: Detail.Model, message: Detail.Message) =>
      Detail.update(current, message, ctx);
    const initial = Detail.init(ctx.route._tag === "Document" ? ctx.route : route, ctx).model;
    const loaded = update(
      initial,
      Detail.Message.LoadedDetail({
        seq: 1,
        data: { doc, pending: [] },
      }),
    );
    const { model } = update(
      loaded.model,
      Detail.Message.LoadedActivity({
        seq: 1,
        data: { payments, history: [], shareViews },
      }),
    );
    return { model, update, ctx };
  };

  const renderDetail = (model: Detail.Model, ctx: ReturnType<typeof ctxFor>) => {
    const send = createSend<Detail.Message>(Symbol("DetailTest"));
    const component = Html.component({
      name: "DetailTest",
      model: Detail.Model,
      message: Detail.Message,
    }).make({
      init: () => model,
      update: ($) => $.model,
      view: (h, current) => renderActions(h, Detail.view(current, ctx, send)),
    });
    return Effect.runPromise(HtmlServer.renderToHtml(component, {}));
  };

  test("init loads detail and honors route dialog param", () => {
    const ctx = ctxFor({ route, locale: "cs" });
    const res = Detail.init(route, ctx);
    expect(res.model.detail._tag).toBe("Loading");
    expect(res.model.activeDialog).toBeNull();
    expect(res.commands?.length).toBe(1);

    const withDlg = Detail.init({ ...route, dialog: "payment" }, ctx);
    expect(withDlg.model.activeDialog).toBe("payment");
  });

  test("document preview renders while online activity is stalled", async () => {
    const ctx = ctxFor({ route, locale: "en" });
    const initial = Detail.init(route, ctx);
    const encoded = Effect.runSync(
      Schema.encodeEffect(Schema.toCodecJson(DocumentView))(sampleProforma),
    );
    const reply = await runCommand({
      commands: initial.commands,
      fetch: () => Response.json(encoded),
      store: { online: () => Effect.never },
    });
    const loaded = Detail.update(initial.model, reply, ctx);
    expect(loaded.model.detail._tag).toBe("Loaded");
    expect(loaded.model.activity._tag).toBe("Loading");
    expect(loaded.commands).toHaveLength(1);
    expect((await renderDetail(loaded.model, ctx)).html).toContain("ZF-2026-0011");
  });

  test("stale-seq safety and prefill of send/payment dialogs on load", () => {
    const ctx = ctxFor({ route });
    const { model } = Detail.init(route, ctx);
    const stale = Detail.update(
      model,
      Detail.Message.LoadedDetail({
        seq: 7,
        data: { doc: sampleProforma, pending: [] },
      }),
      ctx,
    );
    expect(stale.model.detail._tag).toBe("Loading");

    const loaded = Detail.update(
      stale.model,
      Detail.Message.LoadedDetail({
        seq: 1,
        data: { doc: sampleProforma, pending: [] },
      }),
      ctx,
    );
    expect(loaded.model.detail._tag).toBe("Loaded");
    expect(loaded.model.sendTo).toBe("fakturace@alza.example.cz");
    expect(loaded.model.payAmount).toBe("14520");
    expect(Detail.title(loaded.model, ctx)).toBe("ZF-2026-0011");
  });

  test("the palette final invoice route previews without issuing", async () => {
    const destination = { ...route, dialog: "final" as const };
    const ctx = ctxFor({ route: destination, locale: "en" });
    const initial = Detail.init(destination, ctx);
    const loaded = Detail.update(
      initial.model,
      Detail.Message.LoadedDetail({
        seq: 1,
        data: { doc: sampleProforma, pending: [] },
      }),
      ctx,
    );
    expect(loaded.model.activeDialog).toBe("final");
    expect(loaded.commands).toHaveLength(2);
    const paths: string[] = [];
    const reply = await runCommand({
      commands: loaded.commands?.slice(0, 1),
      fetch: (request) => {
        paths.push(new URL(request.url).pathname);
        return jsonDocument({ ...sampleProforma, kind: "invoice", revision: 8 });
      },
    });
    await runCommand({
      commands: loaded.commands?.slice(1),
      fetch: (request) => {
        if (request.method !== "GET") paths.push(new URL(request.url).pathname);
        return Response.json([]);
      },
    });
    expect(paths).toEqual([expect.stringContaining("/final-invoice/preview")]);
    const previewed = Detail.update(loaded.model, reply, ctx);
    expect(previewed.model.dialogPreview._tag).toBe("Loaded");
    expect(previewed.model.pendingAction).toBeNull();
    expect(previewed.commands).toBeUndefined();
  });

  const reasonDialog = (dialog: "cancel" | "correct") => {
    const doc = { ...sampleProforma, kind: "invoice" as const, revision: 7 };
    const { model, update } = loadedDetail(doc);
    const opened = update(model, Detail.Message.OpenedDialog({ dialog }));
    const typed = update(opened.model, Detail.Message.ChangedReason({ value: "Discount" }));
    const ready =
      dialog === "correct"
        ? update(
            typed.model,
            Detail.Message.LoadedDialogPreview({
              seq: typed.model.dialogPreviewSeq,
              data: { _tag: "Document", doc: { ...doc, kind: "credit_note", revision: 8 } },
            }),
          )
        : typed;
    const refreshed = update(ready.model, Detail.Message.CacheChanged());
    const current = update(
      refreshed.model,
      Detail.Message.LoadedDetail({
        seq: 2,
        data: { doc: { ...doc, revision: 9 }, pending: [] },
      }),
    );
    const submit =
      dialog === "correct"
        ? Detail.Message.SubmittedCreditNote()
        : Detail.Message.SubmittedCancel();
    const confirm = async (before: Detail.Model) => {
      const mint = update(before, submit);
      return update(mint.model, await runCommand({ commands: mint.commands }));
    };
    return { doc, update, submit, confirm, current: current.model };
  };

  test.each(["correct", "cancel"] as const)(
    "%s requires renewed confirmation after 412",
    async (dialog) => {
      const { doc, update, submit, confirm, current } = reasonDialog(dialog);
      const first = await confirm(current);
      const headers: Headers[] = [];
      const stale = update(
        first.model,
        await runCommand({
          commands: first.commands,
          fetch: (request) => {
            headers.push(request.headers);
            return Response.json(
              { _tag: "PreconditionFailed", currentRevision: 10 },
              { status: 412 },
            );
          },
        }),
      );
      expect(headers[0]?.get("if-match")).toBe(dialog === "correct" ? '"8"' : '"7"');
      expect(headers[0]?.get("idempotency-key")).toMatch(requestKeyPattern);
      expect(stale.model.dialogError).toContain("Review it again");
      expect(stale.model.pendingRequestKey).toBeNull();
      expect(update(stale.model, submit).commands).toBeUndefined();
      const paths: string[] = [];
      const refreshed = update(
        stale.model,
        await runCommand({
          commands: stale.commands,
          fetch: (request) => {
            paths.push(new URL(request.url).pathname);
            return jsonDocument({
              ...doc,
              kind: dialog === "correct" ? "credit_note" : "invoice",
              revision: 10,
            });
          },
        }),
      );
      expect(paths).toEqual([
        expect.stringContaining(dialog === "correct" ? "/credit-notes/preview" : `/${DOC_ID}`),
      ]);
      expect(refreshed.model.reasonText).toBe("Discount");
      expect(refreshed.model.pendingAction).toBeNull();
      expect(refreshed.model.busy).toBe(false);
      const second = await confirm(refreshed.model);
      expect(second.model.pendingRevision).toBe(10);
      expect(second.model.pendingRequestKey).not.toBe(first.model.pendingRequestKey);
    },
  );

  test.each(["correct", "cancel"] as const)(
    "%s replays the reviewed write after a lost response",
    async (dialog) => {
      const { update, submit, confirm, current } = reasonDialog(dialog);
      const first = await confirm(current);
      const attempts: Request[] = [];
      const loseReply = (request: Request): Response => {
        attempts.push(request);
        throw new TypeError("lost reply");
      };
      const failed = update(
        first.model,
        await runCommand({ commands: first.commands, fetch: loseReply }),
      );
      const closed = update(failed.model, Detail.Message.ClosedDialog());
      const reopened = update(closed.model, Detail.Message.OpenedDialog({ dialog }));
      expect(reopened.commands).toBeUndefined();
      expect(reopened.model.dialogPreview).toEqual(current.dialogPreview);
      const retry = update(reopened.model, submit);
      await runCommand({ commands: retry.commands, fetch: loseReply });
      expect(attempts).toHaveLength(2);
      for (const attempt of attempts) {
        expect(attempt.headers.get("if-match")).toBe(dialog === "correct" ? '"8"' : '"7"');
        expect(attempt.headers.get("idempotency-key")).toBe(first.model.pendingRequestKey);
      }
      const bodies = await Promise.all(Arr.map(attempts, (attempt) => attempt.json()));
      expect(bodies[0]).toMatchObject({ reason: "Discount" });
      expect(bodies[1]).toEqual(bodies[0]);
    },
  );

  test("stale final invoice confirmation requires review of the new proforma revision", async () => {
    const { model, update } = loadedDetail(sampleProforma);
    const opened = update(model, Detail.Message.OpenedDialog({ dialog: "final" }));
    const preview = (revision: number) =>
      Response.json(
        Effect.runSync(
          Schema.encodeEffect(Schema.toCodecJson(DocumentView))({
            ...sampleProforma,
            kind: "invoice",
            revision,
          }),
        ),
      );
    const ready = update(
      opened.model,
      await runCommand({
        commands: opened.commands,
        fetch: () => preview(8),
      }),
    );
    const confirm = async (current: Detail.Model) => {
      const mint = update(current, Detail.Message.SubmittedFinalInvoice());
      return update(mint.model, await runCommand({ commands: mint.commands }));
    };
    const first = await confirm(ready.model);
    const headers: Array<Headers> = [];
    const stale = update(
      first.model,
      await runCommand({
        commands: first.commands,
        fetch: (request) => {
          headers.push(request.headers);
          return Response.json({ _tag: "PreconditionFailed", currentRevision: 9 }, { status: 412 });
        },
      }),
    );
    expect(headers[0]?.get("if-match")).toBe('"8"');
    expect(headers[0]?.get("idempotency-key")).toMatch(requestKeyPattern);
    expect(stale.model.dialogPreview._tag).toBe("Loading");
    expect(stale.model.dialogError).toContain("Review the invoice preview again");
    expect(stale.model.pendingRequestKey).toBeNull();
    expect(update(stale.model, Detail.Message.SubmittedFinalInvoice()).commands).toBeUndefined();
    const refreshed = update(
      stale.model,
      await runCommand({
        commands: stale.commands,
        fetch: () => preview(9),
      }),
    );
    expect(refreshed.commands).toBeUndefined();
    const second = await confirm(refreshed.model);
    expect(second.model.pendingRevision).toBe(9);
    expect(second.model.pendingRequestKey).not.toBe(first.model.pendingRequestKey);
  });

  test("a lost final invoice reply keeps the confirmed preview and key on reopen", async () => {
    const { model, update } = loadedDetail(sampleProforma);
    const opened = update(model, Detail.Message.OpenedDialog({ dialog: "final" }));
    const ready = update(
      opened.model,
      Detail.Message.LoadedDialogPreview({
        seq: opened.model.dialogPreviewSeq,
        data: { _tag: "Document", doc: { ...sampleProforma, kind: "invoice", revision: 8 } },
      }),
    );
    const mint = update(ready.model, Detail.Message.SubmittedFinalInvoice());
    const first = update(mint.model, await runCommand({ commands: mint.commands }));
    const failed = update(
      first.model,
      await runCommand({
        commands: first.commands,
        fetch: () => {
          throw new TypeError("lost reply");
        },
      }),
    );
    const closed = update(failed.model, Detail.Message.ClosedDialog());
    const reopened = update(closed.model, Detail.Message.OpenedDialog({ dialog: "final" }));
    expect(reopened.commands).toBeUndefined();
    expect(reopened.model.dialogPreview).toEqual(ready.model.dialogPreview);
    const retry = update(reopened.model, Detail.Message.SubmittedFinalInvoice());
    expect(retry.model.pendingRequestKey).toBe(first.model.pendingRequestKey);
    expect(retry.model.pendingRevision).toBe(8);
    expect(retry.commands).toHaveLength(1);
  });

  test("a settled proforma can issue a Final Invoice and an invoice can issue a Credit Note", () => {
    const ctx = ctxFor({ route, locale: "en" });
    const { model } = Detail.init(route, ctx);
    const loaded = Detail.update(
      model,
      Detail.Message.LoadedDetail({
        seq: 1,
        data: { doc: sampleProforma, pending: [] },
      }),
      ctx,
    );

    const openFinal = Detail.update(
      loaded.model,
      Detail.Message.OpenedDialog({ dialog: "final" }),
      ctx,
    );
    expect(openFinal.model.activeDialog).toBe("final");
    expect(openFinal.model.dialogPreview._tag).toBe("Loading");
    expect(
      Detail.update(openFinal.model, Detail.Message.SubmittedFinalInvoice(), ctx).commands,
    ).toBeUndefined();
    const finalPreviewed = Detail.update(
      openFinal.model,
      Detail.Message.LoadedDialogPreview({
        seq: openFinal.model.dialogPreviewSeq,
        data: { _tag: "Document", doc: sampleProforma },
      }),
      ctx,
    );
    const submitFinal = Detail.update(
      finalPreviewed.model,
      Detail.Message.SubmittedFinalInvoice(),
      ctx,
    );
    expect(submitFinal.model.busy).toBe(true);
    expect(submitFinal.commands?.length).toBe(1);

    expect(
      Detail.update(loaded.model, Detail.Message.OpenedDialog({ dialog: "correct" }), ctx).model
        .activeDialog,
    ).toBeNull();

    const invoice = loadedDetail({ ...sampleProforma, kind: "invoice" }, ctx);
    const openCredit = Detail.update(
      invoice.model,
      Detail.Message.OpenedDialog({ dialog: "correct" }),
      ctx,
    );
    const typedReason = Detail.update(
      openCredit.model,
      Detail.Message.ChangedReason({ value: "Price discount" }),
      ctx,
    );
    expect(openCredit.model.dialogPreview._tag).toBe("Idle");
    expect(typedReason.model.dialogPreview._tag).toBe("Loading");
    const creditPreviewed = Detail.update(
      typedReason.model,
      Detail.Message.LoadedDialogPreview({
        seq: typedReason.model.dialogPreviewSeq,
        data: { _tag: "Document", doc: { ...sampleProforma, kind: "credit_note" } },
      }),
      ctx,
    );
    const submitCredit = Detail.update(
      creditPreviewed.model,
      Detail.Message.SubmittedCreditNote(),
      ctx,
    );
    expect(submitCredit.model.busy).toBe(true);
    expect(submitCredit.commands?.length).toBe(1);

    const copyShare = Detail.update(
      loaded.model,
      Detail.Message.ClickedCopyShare({ url: "https://kvitbit.com/i/abc" }),
      ctx,
    );
    expect(copyShare.commands?.length).toBe(1);
    const copied = Detail.update(copyShare.model, Detail.Message.CopiedShare({ ok: true }), ctx);
    expect(copied.outMessage?._tag).toBe("Toast");
  });

  test.each(["document", "reminder"] as const)(
    "send dialog shows the %s preview and gates confirmation",
    async (purpose) => {
      const { model, update, ctx } = loadedDetail({ ...sampleProforma, kind: "invoice" });
      const opened = update(model, Detail.Message.OpenedDialog({ dialog: "send" }));
      const selected =
        purpose === "document"
          ? opened
          : update(opened.model, Detail.Message.ChangedSendPurpose({ value: purpose }));
      const pending =
        purpose === "document"
          ? opened
          : update(
              selected.model,
              Detail.Message.DebouncedDialogPreview({ seq: selected.model.dialogPreviewSeq }),
            );
      const bodies: Array<unknown> = [];
      const fetch = async (request: Request) => {
        bodies.push({ path: new URL(request.url).pathname, body: await request.json() });
        return Response.json({
          purpose,
          to: ["fakturace@alza.example.cz"],
          language: "en",
          subject: "Invoice ZF-2026-0011",
          body: `Preview message for ${purpose}`,
          attachments: [{ filename: "ZF-2026-0011.pdf", contentType: "application/pdf" }],
          armsReminders: true,
        });
      };
      const reply = await runCommand({ commands: pending.commands, fetch });
      expect(bodies[0]).toMatchObject({
        path: expect.stringContaining("/deliveries/preview"),
        body: { to: ["fakturace@alza.example.cz"], purpose },
      });

      // Editing invalidates the preview, so the earlier reply is stale and confirmation is blocked.
      const edited = update(selected.model, Detail.Message.ChangedSendLanguage({ value: "cs" }));
      expect(edited.model.dialogPreview._tag).toBe("Loading");
      expect(update(edited.model, reply).model.dialogPreview._tag).toBe("Loading");
      expect(update(edited.model, Detail.Message.SubmittedSend()).commands).toBeUndefined();

      const debounced = update(
        edited.model,
        Detail.Message.DebouncedDialogPreview({ seq: edited.model.dialogPreviewSeq }),
      );
      const fresh = update(
        debounced.model,
        await runCommand({ commands: debounced.commands, fetch }),
      );
      expect(bodies[1]).toMatchObject({ body: { language: "cs" } });
      expect(fresh.model.dialogPreview._tag).toBe("Loaded");
      const html = (await renderDetail(fresh.model, ctx)).html;
      expect(html).toContain("Invoice ZF-2026-0011");
      expect(html).toContain(`Preview message for ${purpose}`);
      expect(html).toContain("ZF-2026-0011.pdf");
      expect(update(fresh.model, Detail.Message.SubmittedSend()).model.busy).toBe(true);

      const offline = () => {
        throw new TypeError("preview offline");
      };
      const failed = update(
        debounced.model,
        await runCommand({ commands: debounced.commands, fetch: offline }),
      );
      expect(failed.model.dialogPreview._tag).toBe("Failed");
      expect(update(failed.model, Detail.Message.ClickedRetryPreview()).commands?.length).toBe(1);
    },
  );

  const draftStore = () => {
    let draft: PaymentDraft | null = null;
    const calls: PaymentDraftRequest[] = [];
    const paymentDraft = (req: PaymentDraftRequest) => {
      calls.push(req);
      if (req.action === "save") draft = req.draft;
      if (req.action === "clear") draft = null;
      return Effect.succeed(draft);
    };
    return { store: { paymentDraft }, calls };
  };

  test("saves only payment fields and restores them on a new visit without submitting", async () => {
    const { store, calls } = draftStore();
    const { model, update, ctx } = loadedDetail(sampleProforma);
    const opened = update(model, Detail.Message.OpenedDialog({ dialog: "payment" }));
    expect(update(opened.model, Detail.Message.SubmittedPayment()).commands).toBeUndefined();
    const ready = update(opened.model, await runCommand({ commands: opened.commands, store }));
    const typed = {
      ...ready.model,
      payAmount: "24.50",
      payDate: "2026-03-04",
      payMethod: "cash" as const,
      payNote: "private note",
    };
    const save = update(typed, Detail.Message.SavePaymentDraft());
    expect(update(save.model, Detail.Message.SavePaymentDraft()).commands).toBeUndefined();
    const done = update(save.model, await runCommand({ commands: save.commands, store }));
    expect(calls[1]?.workspaceId).toBe(ctx.workspace?.id);
    expect(calls[1]).toEqual({
      workspaceId: expect.any(String),
      documentId: DOC_ID,
      action: "save",
      draft: {
        amount: "24.50",
        paidOn: "2026-03-04",
        method: "cash",
        revision: sampleProforma.revision,
      },
    });
    expect(done.model.pendingRequestKey).toBeNull();
    expect((await renderDetail(done.model, ctx)).html).toContain("Draft saved on this device");
    const fresh = Detail.init({ ...route, dialog: "payment" }, ctx);
    const loaded = update(
      fresh.model,
      Detail.Message.LoadedDetail({
        seq: 1,
        data: { doc: { ...sampleProforma, revision: sampleProforma.revision + 1 }, pending: [] },
      }),
    );
    const restored = update(
      loaded.model,
      await runCommand({ commands: loaded.commands?.slice(0, 1), store }),
    );
    expect(restored.model).toMatchObject({
      payAmount: "24.50",
      payDate: "2026-03-04",
      payMethod: "cash",
      payNote: "",
      draftStatus: "restored",
    });
    expect(restored.commands).toBeUndefined();
    const html = (await renderDetail(restored.model, ctx)).html;
    expect(html).toContain("The document changed");
    expect(html).toMatch(paymentDisabled);
    expect(update(restored.model, Detail.Message.SubmittedPayment()).commands).toBeUndefined();
    const reviewed = update(restored.model, Detail.Message.ReviewedPaymentDraft());
    expect(update(reviewed.model, Detail.Message.SubmittedPayment()).commands).toHaveLength(1);
  });

  test("an offline confirmation preserves the draft but never changes settlement or queues a payment", async () => {
    const { store, calls } = draftStore();
    const { model, update, ctx } = loadedDetail(sampleProforma);
    const opened = update(model, Detail.Message.OpenedDialog({ dialog: "payment" }));
    const ready = update(opened.model, await runCommand({ commands: opened.commands, store }));
    const mint = update(
      { ...ready.model, payAmount: "25", payNote: "private" },
      Detail.Message.SubmittedPayment(),
    );
    const payment = update(mint.model, await runCommand({ commands: mint.commands }));
    const failed = update(
      payment.model,
      await runCommand({
        commands: payment.commands,
        store: { ...store, online: () => Effect.fail(Api.UiError.offline) },
      }),
    );
    expect(failed.model.detail).toEqual(model.detail);
    expect(failed.model.pendingRequestKey).toBe(payment.model.pendingRequestKey);
    expect(failed.model).toMatchObject({
      activeDialog: "payment",
      payNote: "private",
      draftStatus: "saved",
    });
    expect(calls[1]).toMatchObject({ action: "save", draft: { amount: "25" } });
    expect(calls[1]).not.toHaveProperty("draft.note");
    expect(calls[1]).not.toHaveProperty("draft.payNote");
    const html = (await renderDetail(failed.model, ctx)).html;
    expect(html).toContain("You are offline. Connect to the internet to continue.");
    expect(html).toContain("Confirm online");
    expect(failed.commands).toBeUndefined();
  });

  test("a revision rejection refreshes the document and keeps input for review without replay", async () => {
    const { model, update } = loadedDetail(sampleProforma);
    const opened = update(model, Detail.Message.OpenedDialog({ dialog: "payment" }));
    const ready = update(opened.model, await runCommand({ commands: opened.commands }));
    const mint = update(
      { ...ready.model, payAmount: "12", payNote: "private" },
      Detail.Message.SubmittedPayment(),
    );
    const payment = update(mint.model, await runCommand({ commands: mint.commands }));
    const revision = sampleProforma.revision + 1;
    const rejected = update(
      payment.model,
      await runCommand({
        commands: payment.commands,
        fetch: () =>
          Response.json({ _tag: "PreconditionFailed", currentRevision: revision }, { status: 412 }),
      }),
    );
    expect(rejected.model.detail._tag).toBe("Refreshing");
    expect(rejected.model.pendingRequestKey).toBeNull();
    const refreshed = update(
      rejected.model,
      Detail.Message.LoadedDetail({
        seq: 2,
        data: { doc: { ...sampleProforma, revision }, pending: [] },
      }),
    );
    expect(refreshed.model).toMatchObject({
      payAmount: "12",
      payNote: "private",
      activeDialog: "payment",
    });
    expect(update(refreshed.model, Detail.Message.SubmittedPayment()).commands).toBeUndefined();
  });

  test("unavailable local storage keeps the payment form and reports no saved draft", async () => {
    const { model, update, ctx } = loadedDetail(sampleProforma);
    const opened = update(model, Detail.Message.OpenedDialog({ dialog: "payment" }));
    const ready = update(opened.model, await runCommand({ commands: opened.commands }));
    const save = update({ ...ready.model, payAmount: "90" }, Detail.Message.SavePaymentDraft());
    const failed = update(save.model, await runCommand({ commands: save.commands }));
    expect(failed.model).toMatchObject({
      payAmount: "90",
      busy: false,
      draftStatus: "unavailable",
    });
    expect((await renderDetail(failed.model, ctx)).html).toContain("Keep this dialog open");
  });

  test("reopening a payment after a lost response replays the same request and closes on success", async () => {
    const { model, update } = loadedDetail(sampleProforma);
    const opened = update(model, Detail.Message.OpenedDialog({ dialog: "payment" }));
    const ready = update(opened.model, await runCommand({ commands: opened.commands }));
    const typed = update(ready.model, Detail.Message.ChangedPayAmount({ value: "300" }));
    const mint = update(typed.model, Detail.Message.SubmittedPayment());
    const payment = update(mint.model, await runCommand({ commands: mint.commands }));
    const requests: Array<{
      path: string;
      key: string | null;
      revision: string | null;
      body: unknown;
    }> = [];
    const fetch = async (request: Request) => {
      requests.push({
        path: new URL(request.url).pathname,
        key: request.headers.get("idempotency-key"),
        revision: request.headers.get("if-match"),
        body: await request.json(),
      });
      if (requests.length === 1) throw new TypeError("lost payment reply");
      return Response.json({ payment: {}, settlement: "paid", issued: [] }, { status: 201 });
    };
    const failed = update(payment.model, await runCommand({ commands: payment.commands, fetch }));
    expect(failed.model.dialogError).not.toBeNull();
    const close = update(failed.model, Detail.Message.ClosedDialog());
    const reopen = update(close.model, Detail.Message.OpenedDialog({ dialog: "payment" }));
    const changed = update(reopen.model, Detail.Message.ChangedPayAmount({ value: "400" }));
    const retry = update(changed.model, Detail.Message.SubmittedPayment());
    const { store, calls } = draftStore();
    const done = update(retry.model, await runCommand({ commands: retry.commands, fetch, store }));
    expect(calls).toMatchObject([{ action: "clear", documentId: DOC_ID }]);
    expect(requests[0]?.path).toEndWith("/payments");
    expect(requests[0]?.body).toMatchObject({
      target: { document: DOC_ID },
      amount: { amount: "300" },
    });
    expect(requests[0]?.revision).toBe(`"${sampleProforma.revision}"`);
    expect(requests[0]?.key).toMatch(requestKeyPattern);
    expect(requests[1]).toEqual(requests[0]);
    expect(done.model.pendingRequestKey).toBeNull();
    expect(done.model.activeDialog).toBeNull();
    expect(done.outMessage?._tag).toBe("Toast");
  });

  test("detail renders role and lifecycle permissions and enforces them in update", async () => {
    const accountant = loadedDetail(
      sampleProforma,
      ctxFor({ route, locale: "en", session: sessionWithRole("accountant") }),
    );
    const accountantHtml = (await renderDetail(accountant.model, accountant.ctx)).html;
    expect(accountantHtml).toContain("Download PDF");
    expect(accountantHtml).not.toContain("Record payment");
    expect(accountantHtml).not.toContain("Issue final invoice");
    expect(accountantHtml).not.toContain("/edit");
    expect(accountantHtml).not.toContain("document-more");
    expect(
      accountant.update(accountant.model, Detail.Message.OpenedDialog({ dialog: "payment" })).model
        .activeDialog,
    ).toBeNull();
    expect(
      accountant.update(
        { ...accountant.model, activeDialog: "payment" },
        Detail.Message.SubmittedPayment(),
      ).commands,
    ).toBeUndefined();
    const draftAccountant = loadedDetail({ ...sampleProforma, status: "draft" }, accountant.ctx);
    expect((await renderDetail(draftAccountant.model, accountant.ctx)).html).not.toContain(
      ">Issue<",
    );
    expect(
      draftAccountant.update(
        { ...draftAccountant.model, activeDialog: "issue" },
        Detail.Message.SubmittedIssueDraft(),
      ).commands,
    ).toBeUndefined();

    const locked = { ...sampleProforma, locked: true };
    const member = loadedDetail(
      locked,
      ctxFor({ route, locale: "en", session: sessionWithRole("member") }),
    );
    const admin = loadedDetail(
      locked,
      ctxFor({ route, locale: "en", session: sessionWithRole("admin") }),
    );
    expect((await renderDetail(member.model, member.ctx)).html).not.toContain(">Unlock<");
    expect((await renderDetail(admin.model, admin.ctx)).html).toContain(">Unlock<");
    const adminHtml = (await renderDetail(admin.model, admin.ctx)).html;
    expect(adminHtml).toContain("document-more");
    expect(adminHtml).toContain(`/templates/new?tab=schedule&amp;from=${DOC_ID}`);
    const unlock = {
      ...member.model,
      activeDialog: "unlock" as const,
      reasonText: "Correct a line",
    };
    expect(member.update(unlock, Detail.Message.SubmittedUnlock()).commands).toBeUndefined();
    expect(admin.update(unlock, Detail.Message.SubmittedUnlock()).commands?.length).toBe(1);
  });

  test("renders recorded payments with their tax document and remove action", async () => {
    const ctx = ctxFor({ route: { ...route, tab: "payments" }, locale: "en" });
    const { model: empty } = loadedDetail(sampleProforma, ctx);
    expect((await renderDetail(empty, ctx)).html).toContain("No payments recorded");

    const { model } = loadedDetail(sampleProforma, ctx, [
      {
        id: PaymentId.make("0193a000-0000-7000-8000-000000000701"),
        revision: 1,
        target: { document: DOC_ID },
        amount: sampleProforma.totals.gross,
        method: "bank_transfer",
        note: "November settlement",
        paidOn: IsoDate.make("2026-11-10"),
        createdAt: "2026-11-10T00:00:00Z",
        taxDocument: DOC_ID,
      },
    ]);
    const { html } = await renderDetail(model, ctx);
    expect(html).toContain("November settlement");
    expect(html).toContain(">Remove<");
    const removal = await renderDetail({ ...model, activeDialog: "removePayment" }, ctx);
    expect(removal.html).toContain("<dialog");
    expect(removal.html).toContain('aria-labelledby="dlg-remove-pay-title"');
    expect(html).toContain("Tax document");
    // Header action and Payments-card button share one accessible name; hooks tell them apart.
    expect(html).toContain('data-testid="document-action-payment"');
    expect(html).toContain('data-testid="document-payments-record"');
  });

  test("exposes distinct test ids on document actions and dialog submits", async () => {
    const ctx = ctxFor({ route, locale: "en" });
    const { model } = loadedDetail(sampleProforma, ctx);
    const page = await renderDetail(model, ctx);
    for (const id of ["payment", "final", "send", "edit"]) {
      expect(page.html).toContain(`data-testid="document-action-${id}"`);
    }
    const invoice = loadedDetail({ ...sampleProforma, kind: "invoice" }, ctx);
    expect((await renderDetail(invoice.model, ctx)).html).toContain(
      'data-testid="document-action-correct"',
    );
    const dialogHtml = async (dialog: "send" | "payment" | "final") =>
      (await renderDetail({ ...model, activeDialog: dialog }, ctx)).html;
    expect(await dialogHtml("send")).toContain('data-testid="document-send-submit"');
    expect(await dialogHtml("payment")).toContain('data-testid="document-payment-submit"');
    expect(await dialogHtml("final")).toContain('data-testid="document-final-submit"');
    const correcting = await renderDetail({ ...invoice.model, activeDialog: "correct" }, ctx);
    expect(correcting.html).toContain('data-testid="document-correct-submit"');
    const draft = loadedDetail({ ...sampleProforma, status: "draft" }, ctx);
    const issuing = await renderDetail({ ...draft.model, activeDialog: "issue" }, ctx);
    expect(issuing.html).toContain('data-testid="document-action-issue"');
    expect(issuing.html).toContain('data-testid="document-issue-submit"');
  });

  test("issue stays clickable during refresh and sends the confirmed revision even after a newer reply", async () => {
    const doc = { ...sampleProforma, status: "draft" as const };
    const { model, update, ctx } = loadedDetail(doc);
    const opened = update(model, Detail.Message.OpenedDialog({ dialog: "issue" })).model;
    const refreshing = update(opened, Detail.Message.CacheChanged()).model;
    const html = (await renderDetail(refreshing, ctx)).html;
    expect(html).toContain('data-testid="document-issue-submit"');
    expect(html).not.toMatch(issueDisabled);
    const mint = update(refreshing, Detail.Message.SubmittedIssueDraft());
    const newer = update(
      mint.model,
      Detail.Message.LoadedDetail({
        seq: 2,
        data: { doc: { ...doc, revision: doc.revision + 1 }, pending: [] },
      }),
    ).model;
    const issue = update(newer, await runCommand({ commands: mint.commands }));
    const revisions: Array<string | null> = [];
    const reply = await runCommand({
      commands: issue.commands,
      fetch: (request) => {
        revisions.push(request.headers.get("if-match"));
        return new Response(null, { status: 412 });
      },
    });
    expect(revisions).toEqual([`"${doc.revision}"`]);
    expect(reply._tag).toBe("ActionFailed");
  });

  test("opens payment during refresh but waits for detail before writing", async () => {
    const { model, update, ctx } = loadedDetail(sampleProforma);
    const refreshing = update(model, Detail.Message.CacheChanged()).model;
    const reading = update(refreshing, Detail.Message.OpenedDialog({ dialog: "payment" }));
    const opened = update(reading.model, await runCommand({ commands: reading.commands })).model;
    expect(opened.activeDialog).toBe("payment");
    expect((await renderDetail(opened, ctx)).html).toMatch(paymentDisabled);
    const submit = Detail.Message.SubmittedPayment();
    expect(update(opened, submit).commands).toBeUndefined();
    const ready = update(
      opened,
      Detail.Message.LoadedDetail({ seq: 2, data: { doc: sampleProforma, pending: [] } }),
    ).model;
    expect(ready.activeDialog).toBe("payment");
    expect((await renderDetail(ready, ctx)).html).not.toMatch(paymentDisabled);
    expect(update(ready, submit).commands).toHaveLength(1);
  });

  test("a cache refresh does not swallow a share click and the write revalidates the document", async () => {
    const ctx = ctxFor({ route: { ...route, tab: "share" }, locale: "en" });
    const { model, update } = loadedDetail(sampleProforma, ctx);
    const refreshing = update(model, Detail.Message.CacheChanged());
    expect(refreshing.model.detail._tag).toBe("Refreshing");
    const creating = update(refreshing.model, Detail.Message.ClickedCreateShare());
    expect(creating.model.busy).toBe(true);
    const done = update(
      creating.model,
      Detail.Message.ActionSucceeded({ toast: "Created", reload: true }),
    );
    const policies: Array<string | undefined> = [];
    await runCommand({
      commands: done.commands,
      store: {
        get: (request) => {
          policies.push(request.policy);
          return Effect.fail({ _tag: "Offline" });
        },
      },
    });
    expect(policies).toEqual(["networkFirst"]);
  });

  test("renders the sharing controls for an active link", async () => {
    const ctx = ctxFor({ route: { ...route, tab: "share" }, locale: "en" });
    const { model: empty } = loadedDetail(sampleProforma, ctx);
    expect((await renderDetail(empty, ctx)).html).toContain("No active share link yet.");

    const url = "https://example.test/shared-document";
    const { model } = loadedDetail(
      {
        ...sampleProforma,
        share: { url, views: 2, lastViewedAt: null },
      },
      ctx,
    );
    const { html } = await renderDetail(model, ctx);
    expect(html).toContain(url);
    expect(html).toContain("Copy link");
    expect(html).toContain("Revoke link");
  });

  test("lists the link's activity and shows a retry when the activity read fails", async () => {
    const ctx = ctxFor({ route: { ...route, tab: "share" }, locale: "en" });
    const shared = {
      ...sampleProforma,
      share: { url: "https://example.test/s", views: 1, lastViewedAt: null },
    };
    const events: ReadonlyArray<ShareViewEvent> = [
      {
        id: ShareViewId.make("01950000-0000-7000-8000-0000000000a1"),
        kind: "download",
        at: "2026-11-20T10:00:00Z",
        device: "mobile",
      },
    ];
    const listed = (await renderDetail(loadedDetail(shared, ctx, [], events).model, ctx)).html;
    expect(listed).toContain("Recent activity");
    expect(listed).not.toContain("No views or downloads yet.");
    expect(listed).not.toContain("Couldn&#39;t load link activity.");

    const failed = loadedDetail(shared, ctx, [], null);
    const html = (await renderDetail(failed.model, ctx)).html;
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("No views or downloads yet.");
    const retried = failed.update(failed.model, Detail.Message.ClickedRetry());
    expect(retried.commands?.length).toBe(1);
  });

  test("formats bank account by document currency (domestic for CZK, grouped IBAN for EUR)", async () => {
    const ctx = ctxFor({ route, locale: "en" });
    const issuerWithBank = IssuerSnapshot.make({
      workspaceId: "0193a000-0000-7000-8000-000000000100",
      name: "Novák Design s.r.o.",
      ico: "14285714",
      dic: "CZ14285714",
      address: { street: "Křižíkova 34", city: "Praha 8", postalCode: "186 00", country: "CZ" },
      registerEntry: null,
      email: null,
      phone: null,
      web: null,
      regime: "vat_payer",
      bankAccount: {
        id: "01950000-0000-7000-8000-000000000099",
        name: "Fio CZK",
        currency: "CZK",
        accountNumber: "2902502148/2010",
        iban: "CZ7220100000002902502148",
        bic: "FIOBCZPP",
      },
    });
    const czk = loadedDetail({ ...sampleProforma, issuer: issuerWithBank }, ctx);
    const czkHtml = (await renderDetail(czk.model, ctx)).html;
    expect(czkHtml).toContain("2902502148/2010");
    expect(czkHtml).not.toContain("CZ7220100000002902502148");

    const eurDoc: DocumentView = {
      ...sampleProforma,
      issuer: issuerWithBank,
      totals: {
        ...sampleProforma.totals,
        gross: { ...sampleProforma.totals.gross, currency: CurrencyCode.make("EUR") },
      },
    };
    const eur = loadedDetail(eurDoc, ctx);
    const eurHtml = (await renderDetail(eur.model, ctx)).html;
    expect(eurHtml).toContain("CZ72 2010 0000 0029 0250 2148");
  });

  test("omits quantity and unit-price columns when every line is lump-sum and keeps them for mixed documents", async () => {
    const ctx = ctxFor({ route, locale: "cs" });
    const lumpSumDoc: DocumentView = {
      ...sampleProforma,
      lines: [
        LineView.make({
          id: "01900000-0000-7000-8000-000000000101",
          item: null,
          description: "consulting services provided for the period 11/2026",
          quantity: null,
          unit: null,
          unitPrice: "180000",
          treatment: "standard",
          ratePercent: "21",
          amount: "180000",
          deducts: null,
        }),
      ],
    };
    const lumpSumHtml = (await renderDetail(loadedDetail(lumpSumDoc, ctx).model, ctx)).html;
    expect(lumpSumHtml).toContain("consulting services provided for the period 11/2026");
    expect(lumpSumHtml).not.toContain(">Množství<");
    expect(lumpSumHtml).not.toContain(">Cena / j.<");

    const mixedDoc: DocumentView = {
      ...sampleProforma,
      lines: [
        ...lumpSumDoc.lines,
        LineView.make({
          id: "01900000-0000-7000-8000-000000000102",
          item: null,
          description: "Support hours",
          quantity: "2",
          unit: "hod",
          unitPrice: "2000",
          treatment: "standard",
          ratePercent: "21",
          amount: "4000",
          deducts: null,
        }),
      ],
    };
    const mixedHtml = (await renderDetail(loadedDetail(mixedDoc, ctx).model, ctx)).html;
    expect(mixedHtml).toContain(">Množství<");
    expect(mixedHtml).toContain(">Cena / j.<");
    expect(mixedHtml).toContain("2 hod");
  });

  test("labels line total by pricing basis and aligns net subtotal in cs and en", async () => {
    const nonVatIssuer = IssuerSnapshot.make({
      workspaceId: "0193a000-0000-7000-8000-000000000001",
      name: "Non VAT s.r.o.",
      ico: "12345678",
      dic: null,
      address: { street: "Ulice 1", city: "Praha", postalCode: "110 00", country: "CZ" },
      registerEntry: null,
      email: null,
      phone: null,
      web: null,
      regime: "non_vat_payer",
      bankAccount: null,
    });
    const nonVatDoc: DocumentView = {
      ...sampleProforma,
      kind: "invoice",
      taxDocument: false,
      pricesIncludeVat: false,
      issuer: nonVatIssuer,
      lines: [
        LineView.make({
          id: "01900000-0000-7000-8000-000000000103",
          item: null,
          description: "Design work",
          quantity: "1",
          unit: "ks",
          unitPrice: "10000",
          treatment: "outside_scope",
          ratePercent: "0",
          amount: "10000",
          deducts: null,
        }),
      ],
    };
    const cases: ReadonlyArray<{
      readonly doc: DocumentView;
      readonly csLine: string;
      readonly enLine: string;
    }> = [
      {
        doc: { ...sampleProforma, kind: "invoice", pricesIncludeVat: false },
        csLine: "Celkem bez DPH",
        enLine: "Total excl. VAT",
      },
      {
        doc: { ...sampleProforma, kind: "invoice", pricesIncludeVat: true },
        csLine: "Celkem s DPH",
        enLine: "Total incl. VAT",
      },
      {
        doc: { ...sampleProforma, kind: "payment_tax_document", pricesIncludeVat: undefined },
        csLine: "Celkem s DPH",
        enLine: "Total incl. VAT",
      },
      { doc: nonVatDoc, csLine: "Celkem", enLine: "Total" },
    ];
    for (const c of cases) {
      const csCtx = ctxFor({ route, locale: "cs" });
      const csHtml = (await renderDetail(loadedDetail(c.doc, csCtx).model, csCtx)).html;
      expect(csHtml).toContain(`>${c.csLine}<`);
      expect(csHtml).toContain(">Celkem bez DPH<");
      expect(csHtml).not.toContain(">Základ celkem<");

      const enCtx = ctxFor({ route, locale: "en" });
      const enHtml = (await renderDetail(loadedDetail(c.doc, enCtx).model, enCtx)).html;
      expect(enHtml).toContain(`>${c.enLine}<`);
      expect(enHtml).toContain(">Subtotal (excl. VAT)<");
      expect(enHtml).not.toContain(">Net total<");
    }
  });

  test("renders cs and en via SSR", async () => {
    const cs = await renderPath(`/w/${WS}/documents/${DOC_ID}`, { locale: "cs" });
    expect(cs.html).toContain("Doklad");
    const en = await renderPath(`/w/${WS}/documents/${DOC_ID}`, { locale: "en" });
    expect(en.html).toContain("Document");
  });
  describe("draft discard through the local store", () => {
    const draftDoc = { ...sampleProforma, status: "draft", number: null } as const;
    const discard = () => {
      const { model, update } = loadedDetail(draftDoc);
      return update(model, Detail.Message.ClickedDiscardDraft());
    };

    test("confirmed: sends If-Match and leaves for the list", async () => {
      const requests: Array<{ method: string; path: string; revision: string | null }> = [];
      const reply = await runCommand({
        commands: discard().commands,
        fetch: (request) => {
          requests.push({
            method: request.method,
            path: new URL(request.url).pathname,
            revision: request.headers.get("if-match"),
          });
          return new Response(null, { status: 204 });
        },
      });
      expect(requests).toEqual([
        {
          method: "DELETE",
          path: expect.stringMatching(new RegExp(`/documents/${DOC_ID}$`)),
          revision: `"${draftDoc.revision}"`,
        },
      ]);
      expect(reply).toMatchObject({ _tag: "ActionSucceeded", navigateTo: `/w/${WS}/documents` });
    });

    test("queued offline: accepted locally, so it leaves for the list like a confirmed one", async () => {
      const writes: Array<RecordedWrite> = [];
      const reply = await runCommand({
        commands: discard().commands,
        store: queuingStore({ writes }),
      });
      expect(writes).toEqual([
        {
          kind: "documents.discardDraft",
          input: {
            workspaceId: expect.any(String),
            documentId: DOC_ID,
            expectedRevision: draftDoc.revision,
          },
        },
      ]);
      expect(reply).toMatchObject({ _tag: "ActionSucceeded", navigateTo: `/w/${WS}/documents` });
    });

    test("rejected: the failure stays on the detail page", async () => {
      const { model, update } = loadedDetail(draftDoc);
      const clicked = update(model, Detail.Message.ClickedDiscardDraft());
      const reply = await runCommand({
        commands: clicked.commands,
        fetch: () =>
          Response.json({ _tag: "PreconditionFailed", currentRevision: 9 }, { status: 412 }),
      });
      expect(reply._tag).toBe("ActionFailed");
      const failed = update(clicked.model, reply);
      expect(failed.outMessage).toMatchObject({ _tag: "Toast", tone: "error" });
      expect(failed.model.busy).toBe(false);
    });
  });

  test("a document with queued edits shows the pending badge over its confirmed value", async () => {
    const ctx = ctxFor({ route, locale: "en" });
    const pending = Detail.update(
      Detail.init(route, ctx).model,
      Detail.Message.LoadedDetail({
        seq: 1,
        data: {
          doc: sampleProforma,
          pending: [
            {
              intentId: "intent-1",
              kind: "documents.editDraft",
              targetId: DOC_ID,
              attention: false,
            },
          ],
        },
      }),
      ctx,
    );
    const html = (await renderDetail(pending.model, ctx)).html;
    expect(html).toContain("data-pending");
    expect(html).toContain("Waiting to sync");
    const blocked = Detail.update(
      { ...pending.model, activeDialog: "payment" },
      Detail.Message.SubmittedPayment(),
      ctx,
    );
    expect(blocked.commands).toBeUndefined();
    expect(blocked.model.dialogError).toContain("pending changes");
  });
});
