/**
 * Document runners. Revision-guarded endpoints read the record first (`LocalStore.get`), as the
 * document page does with its loaded bundle; a stale revision fails with `staleRevision`.
 */

import type { DocumentId } from "@kvitbit/domain/contract";
import { MoneyMath } from "@kvitbit/domain/contract";
import { Api } from "@kvitbit/ui-port";
import type { CommandId, Subject } from "@kvitbit/ui-port/commands";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";

import { queuedWrite } from "../../api";
import { downloadFile, writeClipboard } from "../../browser";
import { href } from "../../routing";
import { done, failed, type Runner, type RunRequest, type RunWorkspace } from "./contract";
import { toast } from "./copy";
import {
  amount,
  date,
  email,
  idempotent,
  knownRevision,
  optional,
  param,
  requireSubject,
  requireWorkspace,
  runner,
  text,
} from "./support";

const target = Effect.fn("palette.document.target")(function* (request: RunRequest) {
  const ws = yield* requireWorkspace(request);
  const doc = yield* requireSubject("document")(request);
  return { ws, doc, params: { workspaceId: ws.id, documentId: doc.id } };
});

const current = Effect.fn("palette.document.current")(function* (ws: RunWorkspace, id: DocumentId) {
  const store = yield* LocalStore;
  const got = yield* store.get({
    collection: "documents",
    workspaceId: ws.id,
    id,
    policy: "networkFirst",
  });
  return got.value;
});

/** If-Match comes from what the user saw; the cached or fetched record only when that is unknown. */
const revisionOf = Effect.fn("palette.document.revision")(function* (
  ws: RunWorkspace,
  doc: Extract<Subject, { readonly kind: "document" }>,
) {
  const known = knownRevision(doc);
  if (known !== null) return known;
  const record = yield* current(ws, doc.id);
  return record.revision;
});

const detail = (ws: RunWorkspace, id: DocumentId) =>
  href({ _tag: "Document", ws: ws.slug, id, tab: "preview" });

const issue = runner(
  Effect.fn("palette.document.issue")(function* (request: RunRequest) {
    const { ws, doc, params } = yield* target(request);
    const revision = yield* revisionOf(ws, doc);
    const headers = { ...idempotent(request), ...Api.ifMatchHeaders(revision) };
    const store = yield* LocalStore;
    yield* store.online((c) => c.documents.issueDraft({ params, headers, payload: {} }));
    return done({ toast: toast(request.locale, "issued"), refresh: true });
  }),
);

/** Offline-safe (ADR-0014): a queued discard still leaves the draft's page. */
const discardDraft = runner(
  Effect.fn("palette.document.discardDraft")(function* (request: RunRequest) {
    const { ws, doc, params } = yield* target(request);
    const revision = yield* revisionOf(ws, doc);
    const left = (key: "discarded" | "discardQueued") =>
      done({
        toast: toast(request.locale, key),
        navigate: href({ _tag: "Documents", ws: ws.slug, query: {} }),
      });
    return yield* queuedWrite(
      "documents.discardDraft",
      { ...params, expectedRevision: revision },
      { confirmed: () => left("discarded"), queued: () => left("discardQueued"), failed },
    );
  }),
);

const send = runner(
  Effect.fn("palette.document.send")(function* (request: RunRequest) {
    const recipient = yield* param("recipient", optional(email))(request);
    const { params } = yield* target(request);
    const headers = idempotent(request);
    const store = yield* LocalStore;
    const payload = recipient === undefined ? {} : { to: [recipient] };
    yield* store.online((c) => c.documents.send({ params, headers, payload }));
    return done({ toast: toast(request.locale, "sent"), refresh: true });
  }),
);

const downloadPdf = runner(
  Effect.fn("palette.document.downloadPdf")(function* (request: RunRequest) {
    const { params } = yield* target(request);
    yield* downloadFile({
      path: `/api/v1/workspaces/${params.workspaceId}/documents/${params.documentId}/pdf`,
    });
    return done({ toast: toast(request.locale, "pdfSaved") });
  }),
);

/** The amount is in the document's currency; the page's payment dialog does the same. */
const recordPayment = runner(
  Effect.fn("palette.document.recordPayment")(function* (request: RunRequest) {
    const value = yield* param("amount", amount)(request);
    const paidOn = yield* param("paidOn", optional(date))(request);
    const { ws, params } = yield* target(request);
    const doc = yield* current(ws, params.documentId);
    const headers = { ...idempotent(request), ...Api.ifMatchHeaders(doc.revision) };
    const payment = {
      target: { document: params.documentId },
      amount: MoneyMath.make(value, doc.totals.gross.currency),
    };
    const payload = paidOn === undefined ? payment : { ...payment, paidOn };
    const store = yield* LocalStore;
    yield* store.online((c) =>
      c.payments.record({ params: { workspaceId: ws.id }, headers, payload }),
    );
    return done({ toast: toast(request.locale, "paymentRecorded"), refresh: true });
  }),
);

const lock = runner(
  Effect.fn("palette.document.lock")(function* (request: RunRequest) {
    const { params } = yield* target(request);
    const store = yield* LocalStore;
    yield* store.online((c) => c.documents.lock({ params }));
    return done({ toast: toast(request.locale, "locked"), refresh: true });
  }),
);

/**
 * Unlock and cancel need a reason. Without one (an older catalog without the `reason` step) the
 * command opens the document, whose dialog asks for it.
 */
const unlock = runner(
  Effect.fn("palette.document.unlock")(function* (request: RunRequest) {
    const { ws, params } = yield* target(request);
    const reason = yield* param(request, "reason", optional(text));
    if (reason === undefined) return done({ navigate: detail(ws, params.documentId) });
    const store = yield* LocalStore;
    yield* store.online((c) => c.documents.unlock({ params, payload: { reason } }));
    return done({ toast: toast(request.locale, "unlocked"), refresh: true });
  }),
);

const cancel = runner(
  Effect.fn("palette.document.cancel")(function* (request: RunRequest) {
    const { ws, params } = yield* target(request);
    const reason = yield* param(request, "reason", optional(text));
    if (reason === undefined) return done({ navigate: detail(ws, params.documentId) });
    const headers = idempotent(request);
    const store = yield* LocalStore;
    yield* store.online((c) => c.documents.cancel({ params, headers, payload: { reason } }));
    return done({ toast: toast(request.locale, "cancelled"), refresh: true });
  }),
);

const finalInvoice = runner(
  Effect.fn("palette.document.finalInvoice")(function* (request: RunRequest) {
    const { ws, params } = yield* target(request);
    const headers = idempotent(request);
    const store = yield* LocalStore;
    const created = yield* store.online((c) =>
      c.documents.issueFinalInvoice({ params, headers, payload: {} }),
    );
    return done({ toast: toast(request.locale, "finalIssued"), navigate: detail(ws, created.id) });
  }),
);

/** Creates the public link and copies it, so it can be pasted straight away. */
const share = runner(
  Effect.fn("palette.document.share")(function* (request: RunRequest) {
    const { ws, params } = yield* target(request);
    const store = yield* LocalStore;
    const link = yield* store.online((c) => c.shareLinks.create({ params }));
    const copied = yield* writeClipboard(link.url);
    // Without the clipboard the link would be lost: open the share tab that shows it.
    return copied
      ? done({ toast: toast(request.locale, "shareCopied"), refresh: true })
      : done({
          toast: toast(request.locale, "shareCreated"),
          navigate: href({ _tag: "Document", ws: ws.slug, id: params.documentId, tab: "share" }),
          refresh: true,
        });
  }),
);

const revokeShare = runner(
  Effect.fn("palette.document.revokeShare")(function* (request: RunRequest) {
    const { params } = yield* target(request);
    const store = yield* LocalStore;
    yield* store.online((c) => c.shareLinks.revoke({ params }));
    return done({ toast: toast(request.locale, "shareRevoked"), refresh: true });
  }),
);

export const DOCUMENT_RUNNERS = {
  "document.issue": issue,
  "document.discardDraft": discardDraft,
  "document.send": send,
  "document.downloadPdf": downloadPdf,
  "document.recordPayment": recordPayment,
  "document.lock": lock,
  "document.unlock": unlock,
  "document.cancel": cancel,
  "document.finalInvoice": finalInvoice,
  "document.share": share,
  "document.revokeShare": revokeShare,
} satisfies Partial<Record<CommandId, Runner>>;
