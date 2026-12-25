/**
 * The stored delivery (`deliveries` table): the intent row of rule J1 and the immutable
 * snapshot of rule J3 (recipients, language, subject, body and the document view at the revision
 * current when it was queued), plus its status and dispatch outcome.
 */
import {
  ContactId,
  DeliveryId,
  DeliveryPurpose,
  DocumentId,
  type DocumentView,
  ImageRef,
  IsoDate,
  Locale,
  Money,
  PdfTemplate,
  ShareLinkId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import { defineCollection } from "../../../store/tables";
import { DocumentViewCodec } from "../view";

export const DeliveryStatus = Schema.Literals(["queued", "sending", "sent", "failed", "skipped"]);
export type DeliveryStatus = typeof DeliveryStatus.Type;

/** An automatic reminder's step: the due date it was computed from and its offset (D16). */
export const ReminderStepRecord = Schema.Struct({
  dueOn: IsoDate,
  offsetDays: Schema.Int,
  /** `sequence` of the send that armed the reminders this step belongs to (0: none). */
  armedBy: Schema.Int,
});
export type ReminderStepRecord = typeof ReminderStepRecord.Type;

const DeliveryViewCodec: Schema.Codec<DocumentView, unknown> = DocumentViewCodec;

/** Frozen workspace branding captured when a delivery is queued (J3). */
export const DeliveryBrandingSnapshot = Schema.Struct({
  workspaceRevision: Schema.Finite,
  accentColor: Schema.String,
  footerText: Schema.NullOr(Schema.String),
  logo: Schema.NullOr(ImageRef),
  stamp: Schema.NullOr(ImageRef),
});
export type DeliveryBrandingSnapshot = typeof DeliveryBrandingSnapshot.Type;

/**
 * Enqueue-time render metadata stored alongside a delivery (J3):
 * - `Frozen`: complete snapshot captured at enqueue;
 * - `Legacy`: decoded from an older row written before snapshots existed.
 */
export const DeliveryRenderSnapshot = Schema.Union([
  Schema.TaggedStruct("Frozen", {
    variableSymbol: Schema.NullOr(Schema.String),
    orderNumber: Schema.NullOr(Schema.String),
    note: Schema.NullOr(Schema.String),
    amountDue: Schema.BigDecimal,
    template: PdfTemplate,
    branding: Schema.optional(DeliveryBrandingSnapshot),
  }),
  Schema.TaggedStruct("Legacy", {}),
]);
export type DeliveryRenderSnapshot = typeof DeliveryRenderSnapshot.Type;
export type FrozenDeliveryRenderSnapshot = Extract<
  DeliveryRenderSnapshot,
  { readonly _tag: "Frozen" }
>;

/** Frozen copy around each link placeholder, plus the non-secret derivation reference. */
export const DeliveryLinkSnapshot = Schema.Struct({
  id: ShareLinkId,
  keyVersion: Schema.Int,
  subjectParts: Schema.Array(Schema.String),
  bodyParts: Schema.Array(Schema.String),
});
export type DeliveryLinkSnapshot = typeof DeliveryLinkSnapshot.Type;

/** Explicit email format version: 1 = plain copy layout, 2 = structured template layout. */
export const DeliveryFormatVersion = Schema.Literals([1, 2]);
export type DeliveryFormatVersion = typeof DeliveryFormatVersion.Type;

export const DeliveryRecord = Schema.Struct({
  id: DeliveryId,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  documentId: DocumentId,
  /** 1, 2, ... per document in queueing order (unique `deliveries_document_sequence`). */
  sequence: Schema.Int,
  /** The document revision the snapshot was taken at (J3). */
  documentRevision: Schema.Finite,
  purpose: DeliveryPurpose,
  status: DeliveryStatus,
  to: Schema.Array(Schema.String),
  replyTo: Schema.NullOr(Schema.String),
  language: Locale,
  subject: Schema.String,
  /** Explicit email layout format version (1 = plain copy, 2 = structured template). */
  formatVersion: Schema.optional(DeliveryFormatVersion),
  /** The frozen email summary amount. */
  emailAmount: Schema.optional(Money),
  body: Schema.String.pipe(Schema.NullOr, Schema.optional),
  linkSnapshot: DeliveryLinkSnapshot.pipe(Schema.NullOr, Schema.optional),
  /** The document as queued (J3); the PDF attachment is rendered from it. */
  view: DeliveryViewCodec,
  /** Frozen enqueue-time render metadata (J3); `Legacy` for pre-snapshot rows. */
  renderSnapshot: Schema.optional(DeliveryRenderSnapshot),
  attachment: Schema.Struct({
    filename: Schema.String,
    contentType: Schema.String,
    template: PdfTemplate,
  }),
  /** The document's Contact when queued (recipients are reused only for the same buyer). */
  contactId: ContactId,
  /** This purpose "document" send armed reminders that were off (a new arm, D16). */
  arms: Schema.Boolean,
  /** The document's due date when queued (a later change re-arms reminders, D16). */
  dueOn: IsoDate,
  /** Set for an automatic reminder (selection, reminders/); null for a send (manual or not). */
  reminder: Schema.NullOr(ReminderStepRecord),
  /** Dispatch attempts that reached the EmailSender. */
  attempts: Schema.Int,
  /** The last retryable dispatch outcome; `outcome_unknown` means the provider may have it. */
  lastOutcome: Schema.NullOr(Schema.Literals(["not_accepted", "outcome_unknown"])),
  /** Why the delivery failed or was skipped. */
  failure: Schema.NullOr(Schema.String),
  /** Provider attempted on a retryable/unknown dispatch so retries stay pinned (L-12). */
  attemptedProvider: Schema.NullOr(Schema.String).pipe(Schema.optional),
  provider: Schema.NullOr(Schema.String),
  providerMessageId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type DeliveryRecord = typeof DeliveryRecord.Type;

/** One automatic reminder per document, due date and offset (no stored schedule, D16). */
export const REMINDER_STEP = "deliveries_reminder_step";
export const DOCUMENT_SEQUENCE = "deliveries_document_sequence";

export const DeliveriesTable = defineCollection<DeliveryRecord>({
  name: "deliveries",
  entity: "Delivery",
  schema: DeliveryRecord,
  view: true,
  unique: [
    {
      name: DOCUMENT_SEQUENCE,
      scope: "workspace",
      key: (row) => [row.documentId, row.sequence],
    },
    {
      name: REMINDER_STEP,
      scope: "workspace",
      // A step skipped before any attempt is released, so it can be queued again (D16).
      key: (row) =>
        row.reminder === null || isReleased(row)
          ? null
          : [row.documentId, row.reminder.dueOn, row.reminder.offsetDays, row.reminder.armedBy],
    },
  ],
});

/**
 * Skipped before any dispatch attempt could reach the provider: its reminder step no longer
 * counts as taken. A row skipped after `claim` (a restarted job) carries `outcome_unknown`,
 * because the job may have died after the provider accepted it, so its step stays taken.
 */
export const isReleased = (
  row: Pick<DeliveryRecord, "status" | "attempts" | "lastOutcome">,
): boolean => row.status === "skipped" && row.attempts === 0 && row.lastOutcome === null;

/** Statuses no job step changes again. */
export const isTerminal = (status: DeliveryStatus): boolean =>
  status === "sent" || status === "failed" || status === "skipped";
