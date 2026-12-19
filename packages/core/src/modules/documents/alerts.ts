/**
 * Business `AlertTopic` emission helpers for Documents (ADR-0016 §2): `document.issued`,
 * `document.cancelled`, and `document.paid`. Always called inside the committing `CoreStore`
 * transaction; `document.paid` fires only on `!isPaid(before) && isPaid(after)`.
 */
import type { Caller, DocumentId, DocumentSettlement, UserId } from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import { Alerts } from "../notifications/emit";
import type { DocumentRecord } from "./record";

const actorOf = (caller: Caller): UserId | null =>
  caller._tag === "Member" ? caller.userId : null;

export const isPaidSettlement = (settlement: DocumentSettlement): boolean =>
  settlement === "paid" || settlement === "overpaid";

export const emitDocumentIssued = Effect.fn("emitDocumentIssued")(function* (
  caller: Caller,
  doc: DocumentRecord,
) {
  const alerts = yield* Alerts;
  yield* alerts.emit({
    workspaceId: doc.workspaceId,
    actorUserId: actorOf(caller),
    resource: { type: "Document", id: doc.id },
    dedupeKey: `document.issued:${doc.id}`,
    params: {
      topic: "document.issued",
      version: 1,
      documentId: doc.id,
      kind: doc.kind,
      documentNumber: doc.number ?? "",
      currency: doc.currency,
      grossAmount: BigDecimal.format(doc.totals.gross.amount),
      contactName: doc.contact.name,
    },
  });
});

export const emitDocumentCancelled = Effect.fn("emitDocumentCancelled")(function* (
  caller: Caller,
  doc: DocumentRecord,
  creditNoteId: DocumentId | null,
) {
  const alerts = yield* Alerts;
  yield* alerts.emit({
    workspaceId: doc.workspaceId,
    actorUserId: actorOf(caller),
    resource: { type: "Document", id: doc.id },
    dedupeKey: `document.cancelled:${doc.id}`,
    params: {
      topic: "document.cancelled",
      version: 1,
      documentId: doc.id,
      kind: doc.kind,
      documentNumber: doc.number,
      creditNoteId,
    },
  });
});

export const emitDocumentPaidIfEntered = Effect.fn("emitDocumentPaidIfEntered")(function* (
  caller: Caller,
  before: DocumentSettlement,
  after: DocumentRecord,
) {
  if (isPaidSettlement(before) || !isPaidSettlement(after.settlement)) return;
  const alerts = yield* Alerts;
  yield* alerts.emit({
    workspaceId: after.workspaceId,
    actorUserId: actorOf(caller),
    resource: { type: "Document", id: after.id },
    dedupeKey: `document.paid:${after.id}:${after.revision}`,
    params: {
      topic: "document.paid",
      version: 1,
      documentId: after.id,
      kind: after.kind,
      documentNumber: after.number,
      currency: after.currency,
      grossAmount: BigDecimal.format(after.totals.gross.amount),
      paidAmount: BigDecimal.format(after.paidAmount),
      settlement: after.settlement,
    },
  });
});
