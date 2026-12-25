/**
 * Delivery read seam (stage 2: cd-delivery under documents/deliveries/**, and the share-links
 * module; board #529). `DocumentSender` (sender.ts) carries send/previewSend; this tag gives
 * those streams what they read about a document. No authorize (the caller has), Workspace
 * scoped (other Workspace -> NotFound{Document}), runs inside the caller's transaction when
 * there is one. Writes of the reminder choice/outcome from documents/deliveries go through
 * `DocumentsRepo` with a revision bump.
 */
import type {
  ContactId,
  DocumentId,
  DocumentSettlement,
  DocumentStatus,
  DocumentView,
  IsoDate,
  Locale,
  Money,
  NotFound,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ZERO } from "../../engines/decimal";
import type { StoreUnavailable } from "../../store/CoreStore";
import type { RenderOptions } from "./ports";
import { DocumentRenderer } from "./ports";
import type { DocumentRecord } from "./record";
import { isOverdue } from "./record";
import { DocumentsRepo } from "./repo";
import { now, viewOf } from "./support";
import type { ViewContext } from "./view";

export interface DeliveryDocument {
  readonly record: DocumentRecord;
  /** The stored view as of now (`viewOf`: no share, no deliveries). */
  readonly view: DocumentView;
  readonly contactId: ContactId;
  readonly dueOn: IsoDate;
  /** What a `send` stored (rule D16) and the outcome of the last arm. */
  readonly reminders: { readonly choice: DocumentRecord["remindersChoice"]; readonly on: boolean };
  readonly settlement: DocumentSettlement;
  readonly overdue: boolean;
  readonly amountDue: Money;
  readonly lastEditedAt: string | null;
  readonly language: Locale;
  readonly correctedNumber: string | null;
  readonly note: string | null;
  readonly pricesIncludeVat: boolean;
  readonly number: string | null;
}

export interface SharedDocumentLock {
  readonly id: DocumentId;
  readonly workspaceId: WorkspaceId;
  readonly status: DocumentStatus;
  readonly revision: number;
}

export class DocumentDeliveryReads extends Context.Service<
  DocumentDeliveryReads,
  {
    readonly load: (
      workspaceId: WorkspaceId,
      id: DocumentId,
      context?: Pick<ViewContext, "language">,
    ) => Effect.Effect<DeliveryDocument, NotFound | StoreUnavailable>;
    /** Row-locks a document for share-link create/revoke without exposing DocumentsRepo (L-02). */
    readonly lockForShare: (
      workspaceId: WorkspaceId,
      id: DocumentId,
    ) => Effect.Effect<SharedDocumentLock, NotFound | StoreUnavailable>;
    /** Verifies a document exists in the workspace for share-link reads (L-02). */
    readonly exists: (
      workspaceId: WorkspaceId,
      id: DocumentId,
    ) => Effect.Effect<void, NotFound | StoreUnavailable>;
    /** `DocumentRenderer` passthrough (PDF attachment, share page download). */
    readonly render: (
      view: DocumentView,
      options: RenderOptions,
      workspaceId?: WorkspaceId,
    ) => Effect.Effect<Uint8Array>;
  }
>()("@kvitbit/core/modules/documents/delivery/DocumentDeliveryReads") {}

const load = Effect.fn("load")(function* (
  workspaceId: WorkspaceId,
  id: DocumentId,
  context: Pick<ViewContext, "language"> = {},
) {
  const record = yield* (yield* DocumentsRepo).get(workspaceId, id);
  const { today } = yield* now;
  const view = yield* viewOf(record, context);
  return {
    record,
    view,
    contactId: record.contactId,
    dueOn: record.dueOn,
    reminders: { choice: record.remindersChoice, on: record.remindersOn },
    settlement: record.settlement,
    overdue: isOverdue(record, today),
    amountDue: view.amountDue ?? { amount: ZERO, currency: record.currency },
    lastEditedAt: record.lastEditedAt,
    language: record.language,
    correctedNumber: record.correctedNumber,
    note: record.note,
    pricesIncludeVat: record.pricesIncludeVat,
    number: record.number,
  } satisfies DeliveryDocument;
});

const lockForShare = Effect.fn("lockForShare")(function* (
  workspaceId: WorkspaceId,
  id: DocumentId,
) {
  const row = yield* (yield* DocumentsRepo).lock(workspaceId, id);
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    status: row.status,
    revision: row.revision,
  } satisfies SharedDocumentLock;
});

const exists = Effect.fn("exists")(function* (workspaceId: WorkspaceId, id: DocumentId) {
  yield* (yield* DocumentsRepo).get(workspaceId, id);
});

export const DocumentDeliveryReadsLive: Layer.Layer<
  DocumentDeliveryReads,
  never,
  DocumentsRepo | DocumentRenderer
> = Layer.effect(
  DocumentDeliveryReads,
  Effect.gen(function* () {
    // Only the build dependencies: the build-time context may hold a RequestOutcome
    // or transaction frame, and providing them per call would override the caller's own.
    const buildContext = yield* Effect.context<DocumentsRepo>();
    const context = Context.pick(DocumentsRepo)(buildContext);
    const renderer = yield* DocumentRenderer;
    const run = <A, E>(effect: Effect.Effect<A, E, DocumentsRepo>) =>
      Effect.flatMap(Effect.context<never>(), (callSite) =>
        Effect.provideContext(effect, Context.merge(context, callSite)),
      );
    return DocumentDeliveryReads.of({
      // The call site's context wins (its transaction frame).
      load: Effect.fn("DocumentDeliveryReads.load")((ws, id, ctx) => run(load(ws, id, ctx))),
      lockForShare: Effect.fn("DocumentDeliveryReads.lockForShare")((ws, id) =>
        run(lockForShare(ws, id)),
      ),
      exists: Effect.fn("DocumentDeliveryReads.exists")((ws, id) => run(exists(ws, id))),
      render: Effect.fn("DocumentDeliveryReads.render")((view, options, workspaceId) =>
        renderer.render(view, options, workspaceId),
      ),
    });
  }),
);
