/** Helpers shared by the Documents method files. */

import type { DocumentId, DocumentView, WorkspaceId } from "@kvitbit/domain/contract";
import { Conflict, MoneyMath } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import { pragueDate } from "../../engines/calendar";
import { ZERO } from "../../engines/decimal";
import type { StoreUnavailable, UniqueViolation } from "../../store/CoreStore";
import { DocumentActivity } from "./activity";
import type { Composed } from "./compose";
import { amountDueOf, type DocumentRecord, NUMBER_PER_KIND } from "./record";
import { DocumentsRepo } from "./repo";
import type { RelatedDocument, ViewContext } from "./view";
import { toView } from "./view";

/** Prague today and the current instant (ISO). */
export const now = Effect.map(Clock.currentTimeMillis, (millis) => ({
  today: pragueDate(millis),
  at: DateTime.formatIso(DateTime.makeUnsafe(millis)),
}));

/** A new draft record from composed fields. */
export const newDraftRecord: {
  (workspaceId: WorkspaceId, composed: Composed, at: string): (id: DocumentId) => DocumentRecord;
  (id: DocumentId, workspaceId: WorkspaceId, composed: Composed, at: string): DocumentRecord;
} = Fn.dual(
  4,
  (id: DocumentId, workspaceId: WorkspaceId, composed: Composed, at: string): DocumentRecord => ({
    ...composed,
    id,
    workspaceId,
    revision: 1,
    status: "draft",
    locked: false,
    lockedAt: null,
    number: null,
    remindersChoice: "inherit",
    remindersOn: false,
    reminderArm: { epoch: 0, armedDueOn: null },
    links: [],
    paidAmount: ZERO,
    payments: 0,
    settlement: "unpaid",
    scheduleId: null,
    occurrence: null,
    cancelledOn: null,
    correctedNumber: null,
    reason: null,
    createdAt: at,
    updatedAt: at,
    issuedAt: null,
    lastEditedAt: null,
  }),
);

const linkedSummary = (
  row: DocumentRecord,
  linked: ReadonlyArray<DocumentRecord>,
): {
  readonly related: ReadonlyArray<RelatedDocument>;
  readonly creditNotes: ReadonlyArray<DocumentRecord>;
} => {
  const byId = new Map(EffectArray.map(linked, (d) => [d.id, d]));
  const related = EffectArray.flatMap(row.links, (l): ReadonlyArray<RelatedDocument> => {
    const d = byId.get(l.id);
    // A Credit Note prints the corrected number as it was at correction time (D7).
    const number = l.relation === "corrects" ? (row.correctedNumber ?? d?.number) : d?.number;
    return d !== undefined && number !== undefined && number !== null && number !== ""
      ? [{ relation: l.relation, id: d.id, kind: d.kind, number }]
      : [];
  });
  const creditNotes = EffectArray.flatMap(row.links, (l) => {
    if (l.relation !== "corrected_by") return [];
    const d = byId.get(l.id);
    return d === undefined ? [] : [d];
  });
  return { related, creditNotes };
};

/** Linked documents that carry a number, for `DocumentView.related`. */
export const relatedOf = (
  row: DocumentRecord,
): Effect.Effect<ReadonlyArray<RelatedDocument>, StoreUnavailable, DocumentsRepo> =>
  row.links.length === 0
    ? Effect.succeed([])
    : Effect.flatMap(DocumentsRepo, (repo) =>
        Effect.map(
          repo.getMany(
            row.workspaceId,
            EffectArray.map(row.links, (l) => l.id),
          ),
          (linked) => linkedSummary(row, linked).related,
        ),
      );

/**
 * The stored view of a record as of now: `share: null`, `deliveries: []`. It is what delivery
 * snapshots, idempotency results, the renderer and share-link visitors get, so a bearer share
 * URL or the delivery history never lands in stored or replayed data (core-ports.md 66-68).
 * Owner reads add them with `withActivity`; write results never carry them (rule C3).
 */
export const viewOf: {
  (
    row: DocumentRecord,
    extra?: Pick<ViewContext, "language">,
  ): Effect.Effect<DocumentView, StoreUnavailable, DocumentsRepo>;
  (
    extra?: Pick<ViewContext, "language">,
  ): (row: DocumentRecord) => Effect.Effect<DocumentView, StoreUnavailable, DocumentsRepo>;
} = Fn.dual(
  (args) => Predicate.hasProperty(args[0], "id"),
  Effect.fnUntraced(function* (row: DocumentRecord, extra?: Pick<ViewContext, "language">) {
    const { today } = yield* now;
    const linked =
      row.links.length === 0
        ? []
        : yield* (yield* DocumentsRepo).getMany(
            row.workspaceId,
            EffectArray.map(row.links, (l) => l.id),
          );
    const { related, creditNotes } = linkedSummary(row, linked);
    const amountDue = MoneyMath.make(amountDueOf(row, creditNotes), row.currency);
    return toView(row, { ...extra, today, related, amountDue });
  }),
);

/**
 * The owner-facing view of a read: `deliveries` and, when `canReadShare` (the caller holds
 * `share.read`, http-mcp-contracts `get_share_link`), `share` with its bearer URL, from
 * `DocumentActivity`. Without `share.read` the share stays `null`. Apply it to owner reads only,
 * never to a write result or a stored view. Drafts are never shared or sent, so they skip the
 * reads.
 */
export const withActivity: {
  (
    view: DocumentView,
    canReadShare: boolean,
  ): (workspaceId: WorkspaceId) => Effect.Effect<DocumentView, StoreUnavailable, DocumentActivity>;
  (
    workspaceId: WorkspaceId,
    view: DocumentView,
    canReadShare: boolean,
  ): Effect.Effect<DocumentView, StoreUnavailable, DocumentActivity>;
} = Fn.dual(
  3,
  (
    workspaceId: WorkspaceId,
    view: DocumentView,
    canReadShare: boolean,
  ): Effect.Effect<DocumentView, StoreUnavailable, DocumentActivity> =>
    view.status === "draft"
      ? Effect.succeed(view)
      : Effect.gen(function* () {
          const activity = yield* DocumentActivity;
          const share = canReadShare ? yield* activity.share(workspaceId, view.id) : null;
          const deliveries = yield* activity.deliveries(workspaceId, view.id);
          return { ...view, share, deliveries };
        }),
);

/** The numbered write hit `NUMBER_PER_KIND`: `Conflict{duplicate}`; any other index is a defect. */
const numberTaken = (e: UniqueViolation) =>
  e.constraint === NUMBER_PER_KIND
    ? Effect.fail(Conflict.make({ reason: "duplicate" }))
    : Effect.die(e);

/**
 * Direct single-insert of a new numbered document at `revision: 1` (rule D1).
 * `number_reservations_document_fk` is `DEFERRABLE INITIALLY DEFERRED`, so the caller allocates
 * the number and inserts the issued record once without a synthetic draft row.
 */
export const insertIssued = (
  row: DocumentRecord,
): Effect.Effect<DocumentRecord, StoreUnavailable | Conflict, DocumentsRepo> =>
  Effect.flatMap(DocumentsRepo, (repo) =>
    repo.insert(row).pipe(Effect.catchTag("UniqueViolation", numberTaken)),
  );
