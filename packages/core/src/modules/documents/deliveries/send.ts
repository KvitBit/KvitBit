/**
 * `Documents.send` and `Documents.previewSend` (core-ports 4.4, rules D13-D16, C3, J1, J3).
 * Both run the same `plan` (rule D15): state checks, recipients, language, subject,
 * attachment and the reminder resolution; `send` then stores the reminder choice (purpose
 * "document"), queues the delivery with its snapshot, audits, and starts the job after commit.
 */

import type {
  AuditEntry,
  Caller,
  DeliveryPurpose,
  DocumentId,
  EmailText,
  Locale,
  PdfTemplate,
  RequestOptions,
  SendOptions,
  SendPreview,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  Conflict,
  DeliveryId as DeliveryIdSchema,
  DeliveryPurpose as DeliveryPurposeSchema,
  DocumentId as DocumentIdSchema,
  Invalid,
  Locale as LocaleSchema,
  resolveEmailText,
} from "@kvitbit/domain/contract";
import { Numbering } from "@kvitbit/domain/engines";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { DELIVERY_KIND_TITLE, REMINDER_PREFIX } from "../../../engines/statutory";
import { can } from "../../../policy/can";
import { authorizeInWorkspace } from "../../../policy/Policy";
import { appendAudit } from "../../../shared/audit";
import { orUnavailable } from "../../../shared/errors";
import { fxDryRun } from "../../../shared/fx";
import { withIdempotency } from "../../../shared/idempotency";
import { newId } from "../../../shared/ids";
import { CoreStore } from "../../../store/CoreStore";
import { DocumentContacts, DocumentIssuers, type IssuerBranding } from "../ports";
import type { DocumentRecord } from "../record";
import { isArmed } from "../reminders/eligibility";
import { choiceOf, effectiveReminders, stillOwed } from "../reminders/policy";
import { DocumentsRepo } from "../repo";
import { now, viewOf } from "../support";
import { guard } from "../transitions";
import { deliveryAmount, deliveryEmailCopy, resolveEmailCopy } from "./emailCopy";
import { DeliveryJobs } from "./jobs";
import { DeliveryShareLinks } from "./ports";
import type {
  DeliveryBrandingSnapshot,
  DeliveryRecord,
  FrozenDeliveryRenderSnapshot,
  ReminderStepRecord,
} from "./record";
import { REMINDER_STEP } from "./record";
import { DeliveriesRepo } from "./repo";

/** Subject line: "[Reminder: ]<Kind> <number> – <issuer>". */
export const subjectOf: {
  (
    language: Locale,
    record: Pick<DocumentRecord, "kind" | "number" | "issuer">,
  ): (purpose: DeliveryPurpose) => string;
  (
    purpose: DeliveryPurpose,
    language: Locale,
    record: Pick<DocumentRecord, "kind" | "number" | "issuer">,
  ): string;
} = Fn.dual(
  3,
  (
    purpose: DeliveryPurpose,
    language: Locale,
    record: Pick<DocumentRecord, "kind" | "number" | "issuer">,
  ): string => {
    const title = EffectString.trim(
      `${DELIVERY_KIND_TITLE[language][record.kind]} ${record.number ?? ""}`,
    );
    const base = `${title} – ${record.issuer.name}`;
    return purpose === "reminder" ? `${REMINDER_PREFIX[language]}: ${base}` : base;
  },
);

/** The PDF attachment's name, type and template; rendered at dispatch from the snapshot. */
export const attachmentOf: {
  (
    template?: PdfTemplate,
  ): (record: Pick<DocumentRecord, "number" | "id">) => {
    readonly filename: string;
    readonly contentType: string;
    readonly template: PdfTemplate;
  };
  (
    record: Pick<DocumentRecord, "number" | "id">,
    template?: PdfTemplate,
  ): {
    readonly filename: string;
    readonly contentType: string;
    readonly template: PdfTemplate;
  };
} = Fn.dual(
  (args) => Predicate.isObject(args[0]),
  (record: Pick<DocumentRecord, "number" | "id">, template: PdfTemplate = "classic") => ({
    filename: `${EffectString.replace(/[^\p{L}\p{N}._-]+/gu, "_")(record.number ?? record.id)}.pdf`,
    contentType: "application/pdf",
    template,
  }),
);

export const brandingSnapshotOf = (
  branding: IssuerBranding | undefined,
): DeliveryBrandingSnapshot | undefined =>
  branding === undefined
    ? undefined
    : {
        workspaceRevision: branding.workspaceRevision,
        accentColor: branding.accentColor,
        footerText: branding.footerText,
        logo: branding.logo,
        stamp: branding.stamp,
      };

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;

const malformed = (path: ReadonlyArray<string | number>, reason: string) =>
  Invalid.make({ issues: [{ path: [...path], code: "request.malformed", params: { reason } }] });

/** Explicit recipients, else the Contact's billing emails; trimmed, deduped, validated. */
const recipientsOf = Effect.fn("recipientsOf")(function* (
  workspaceId: WorkspaceId,
  record: DocumentRecord,
  to: SendOptions["to"],
) {
  const given =
    to ??
    (yield* (yield* DocumentContacts).forDocument(workspaceId, record.contactId)).billingEmails;
  const recipients = [...new Set(EffectArray.map(given, (email) => EffectString.trim(email)))];
  if (recipients.length === 0) return yield* malformed(["to"], "recipients_required");
  const bad = Option.getOrElse(
    EffectArray.findFirstIndex(recipients, (email) => !EMAIL.test(email)),
    () => -1,
  );
  if (bad >= 0) return yield* malformed(["to", bad], "email_invalid");
  return recipients;
});

/** What a send would do now; shared by send and previewSend (D15). */
export interface SendPlan {
  readonly record: DocumentRecord;
  readonly purpose: DeliveryPurpose;
  readonly to: ReadonlyArray<string>;
  readonly language: Locale;
  readonly subject: string;
  readonly template?: EmailText | undefined;
  readonly replyTo: string | null;
  readonly attachment: ReturnType<typeof attachmentOf>;
  readonly branding?: DeliveryBrandingSnapshot | undefined;
  /** The choice a purpose "document" send stores; null for a reminder (D14 ignores it). */
  readonly choice: ReturnType<typeof choiceOf> | null;
  readonly armsReminders: boolean;
}

export const plan = Effect.fn("plan")(function* (
  caller: Caller,
  workspaceId: WorkspaceId,
  record: DocumentRecord,
  input: SendOptions = {},
) {
  // D13: drafts and cancelled documents are not sent.
  yield* guard(record, "send");
  const purpose = input.purpose ?? "document";
  // D14: a manual reminder needs an owed Invoice or Proforma.
  if (purpose === "reminder" && !stillOwed(record)) {
    return yield* Conflict.make({
      reason: "illegal_transition",
      detail: "reminder.document_settled",
    });
  }
  const to = yield* recipientsOf(workspaceId, record, input.to);
  const language = input.language ?? record.language;
  const { today } = yield* now;
  const issuer = yield* (yield* DocumentIssuers).forDocument(caller, workspaceId, today);
  const contact = yield* (yield* DocumentContacts).forDocument(workspaceId, record.contactId);
  const template = resolveEmailText({
    purpose,
    language,
    send:
      input.subject !== undefined || input.body !== undefined
        ? { subject: input.subject ?? null, body: input.body ?? null }
        : undefined,
    document: record.given.emailTexts,
    contact: contact.defaults.emailTexts,
    workspace: issuer.emailTexts,
  });
  const choice = purpose === "document" ? choiceOf(input.reminders) : null;
  let armsReminders = false;
  if (choice !== null && (record.kind === "invoice" || record.kind === "proforma")) {
    armsReminders = (yield* effectiveReminders(caller, workspaceId, record, today, choice)).arms;
  }
  return {
    record,
    purpose,
    to,
    language,
    subject: subjectOf(purpose, language, record),
    template,
    replyTo: issuer.party.email,
    attachment: attachmentOf(record, issuer.branding?.pdfTemplate ?? "classic"),
    branding: brandingSnapshotOf(issuer.branding),
    choice,
    armsReminders,
  } satisfies SendPlan;
});

export const previewOf = (p: SendPlan): SendPreview => ({
  purpose: p.purpose,
  to: p.to,
  language: p.language,
  subject: p.subject,
  attachments: [{ filename: p.attachment.filename, contentType: p.attachment.contentType }],
  armsReminders: p.armsReminders,
});

const prepareDeliveryShareLink = Effect.fnUntraced(function* (
  caller: Caller,
  record: DocumentRecord,
  at: string,
) {
  const systemDelivery = caller._tag === "System" && can(caller, "document.send");
  const includeShareLink = systemDelivery || can(caller, "share.read");
  if (includeShareLink && can(caller, "share.write")) {
    // All link writes serialize on the document lock. History preserves explicit revocation.
    yield* (yield* DeliveryShareLinks).ensureInitialLink(
      caller,
      { workspaceId: record.workspaceId, id: record.id, revision: record.revision },
      at,
    );
  }
  return includeShareLink;
});

const frozenVariableSymbol = (record: Pick<DocumentRecord, "variableSymbol" | "number">) => {
  if (record.variableSymbol !== null) {
    const trimmed = EffectString.trim(record.variableSymbol);
    if (trimmed.length > 0) return trimmed;
  }
  return record.number === null ? null : Numbering.variableSymbol(record.number);
};

const renderSnapshotOf = (
  p: Omit<SendPlan, "choice" | "armsReminders">,
  amountDue: FrozenDeliveryRenderSnapshot["amountDue"],
): FrozenDeliveryRenderSnapshot => {
  const brandingField = p.branding === undefined ? undefined : { branding: p.branding };
  return {
    _tag: "Frozen",
    variableSymbol: frozenVariableSymbol(p.record),
    orderNumber: p.record.orderNumber,
    note: p.record.note,
    amountDue,
    template: p.attachment.template,
    ...brandingField,
  };
};

/**
 * Inserts the queued delivery with its J3 snapshot (the view as of `record`), audits
 * `document.send` on the Document, and starts the job after the outermost commit (J1).
 * Shared by `send` and the automatic reminder enqueue.
 */
export const queueDelivery = Effect.fn("queueDelivery")(function* (
  caller: Caller,
  workspaceId: WorkspaceId,
  p: Omit<SendPlan, "choice" | "armsReminders">,
  reminder: ReminderStepRecord | null,
  extraChanges: AuditEntry["changes"] = [],
  arms = false,
) {
  const { at } = yield* now;
  const id = yield* newId(DeliveryIdSchema.make);
  const includeShareLink = yield* prepareDeliveryShareLink(caller, p.record, at);
  const amount = yield* deliveryAmount(p.record);
  const copy = yield* deliveryEmailCopy(p.record, p, includeShareLink, amount);
  const row: DeliveryRecord = {
    id,
    workspaceId,
    revision: 1,
    documentId: p.record.id,
    // Per-document order, assigned under the document row lock the caller holds.
    sequence: (yield* (yield* DeliveriesRepo).byDocument(workspaceId, p.record.id)).length + 1,
    documentRevision: p.record.revision,
    contactId: p.record.contactId,
    arms,
    dueOn: p.record.dueOn,
    purpose: p.purpose,
    status: "queued",
    to: p.to,
    replyTo: p.replyTo,
    language: p.language,
    ...copy,
    formatVersion: 2,
    emailAmount: amount,
    renderSnapshot: renderSnapshotOf(p, amount.amount),
    // The view in the delivery's language (statutory notes, labels), as the PDF prints it.
    view: yield* viewOf(p.record, { language: p.language }),
    attachment: p.attachment,
    reminder,
    attempts: 0,
    lastOutcome: null,
    failure: null,
    provider: null,
    providerMessageId: null,
    createdAt: at,
    updatedAt: at,
  };
  const repo = yield* DeliveriesRepo;
  const store = yield* CoreStore;
  // The insert runs as a savepoint, so a reminder step queued concurrently (unique
  // `deliveries_reminder_step`) returns that delivery without aborting the caller's
  // transaction or auditing twice. Other ids are fresh.
  const taken = yield* store.transaction(repo.insert(row)).pipe(
    Effect.as(null),
    Effect.catchTag("UniqueViolation", (e) =>
      reminder === null || e.constraint !== REMINDER_STEP
        ? Effect.die(e)
        : Effect.flatMap(
            repo.reminderStep(workspaceId, { documentId: p.record.id, ...reminder }),
            (existing) =>
              Option.isSome(existing) ? Effect.succeed(existing.value) : Effect.die(e),
          ),
    ),
  );
  if (taken !== null) return taken;
  yield* appendAudit(caller, {
    workspaceId,
    subject: { entity: "Document", id: p.record.id },
    action: "document.send",
    revision: p.record.revision,
    changes: [
      { path: "delivery", before: null, after: row.id },
      { path: "purpose", before: null, after: p.purpose },
      { path: "to", before: null, after: EffectArray.join(p.to, ", ") },
      ...extraChanges,
      ...(reminder === null
        ? []
        : [{ path: "reminder", before: null, after: `${reminder.dueOn}+${reminder.offsetDays}` }]),
    ],
  });
  const jobs = yield* DeliveryJobs;
  yield* (yield* CoreStore).afterCommit(jobs.start(workspaceId, row.id));
  return row;
});

const SendPayload = Schema.Struct({
  id: DocumentIdSchema,
  input: Schema.optional(
    Schema.Struct({
      to: Schema.String.pipe(Schema.Array, Schema.optional),
      language: Schema.optional(LocaleSchema),
      reminders: Schema.optional(Schema.Boolean),
      purpose: Schema.optional(DeliveryPurposeSchema),
      subject: Schema.optional(Schema.String),
      body: Schema.optional(Schema.String),
    }),
  ),
});

export const SendResultCodec = Schema.Struct({
  deliveryId: DeliveryIdSchema,
  status: Schema.Literal("queued"),
});

const applySendReminderState = Effect.fnUntraced(function* (locked: DocumentRecord, p: SendPlan) {
  const changes: Array<AuditEntry["changes"][number]> = [];
  if (p.choice === null) return { record: locked, changes, newArm: false };
  // D16: the Document's own choice, arm outcome and reminder arm state resolved now
  // (Credit Notes and PTDs never arm).
  const remindersOn = p.armsReminders;
  const newArm = remindersOn && !isArmed(locked);
  const nextArm =
    locked.kind === "invoice" || locked.kind === "proforma"
      ? {
          epoch: newArm ? locked.reminderArm.epoch + 1 : locked.reminderArm.epoch,
          armedDueOn: locked.dueOn,
        }
      : locked.reminderArm;
  const choiceChanged = locked.remindersChoice !== p.choice || locked.remindersOn !== remindersOn;
  const armChanged =
    locked.reminderArm.epoch !== nextArm.epoch ||
    locked.reminderArm.armedDueOn !== nextArm.armedDueOn;
  if (!(choiceChanged || armChanged)) return { record: locked, changes, newArm };
  if (choiceChanged) {
    changes.push(
      { path: "remindersChoice", before: locked.remindersChoice, after: p.choice },
      { path: "remindersOn", before: locked.remindersOn, after: remindersOn },
    );
  }
  const { at } = yield* now;
  const record = yield* (yield* DocumentsRepo)
    .update(
      { ...locked, remindersChoice: p.choice, remindersOn, reminderArm: nextArm, updatedAt: at },
      locked.revision,
    )
    // The row is locked (revision cannot move) and no unique key changes.
    .pipe(Effect.catchTag(["Conflict", "UniqueViolation"], (e) => Effect.die(e)));
  return { record, changes, newArm };
});

/**
 * Queue email delivery (never fails on provider outage: dispatch is the job's). Runs nested
 * in a caller's transaction as a savepoint (issue with send, recurring issuance as System,
 * board #399); a `requestKey` makes it replay-safe (C3) when it is the outermost call.
 */
export const send = Effect.fn("send")(
  function* (caller: Caller, id: DocumentId, input?: SendOptions, opts?: RequestOptions) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "document.send");
    return yield* withIdempotency(
      {
        scope: { _tag: "Workspace", workspaceId },
        key: opts?.requestKey,
        onClaim: opts?.onClaim,
        method: "Documents.send",
        payload: {
          schema: SendPayload,
          value: input === undefined ? { id } : { id, input },
        },
        result: SendResultCodec,
      },
      Effect.gen(function* () {
        const repo = yield* DocumentsRepo;
        const locked = yield* repo.lock(workspaceId, id);
        const p = yield* plan(caller, workspaceId, locked, input);
        const { record, changes, newArm } = yield* applySendReminderState(locked, p);
        const delivery = yield* queueDelivery(
          caller,
          workspaceId,
          { ...p, record },
          null,
          changes,
          newArm,
        );
        return { deliveryId: delivery.id, status: "queued" as const };
      }),
    );
  },
  (_) => orUnavailable(_),
);

/** Dry run of `send` (D15): same policy check and plan, nothing stored. */
export const previewSend = Effect.fn("previewSend")(
  function* (caller: Caller, id: DocumentId, input?: SendOptions) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "document.send");
    const record = yield* (yield* DocumentsRepo).get(workspaceId, id);
    const value_1 = yield* plan(caller, workspaceId, record, input);
    const amount = yield* deliveryAmount(record);
    const snapshot = yield* deliveryEmailCopy(record, value_1, can(caller, "share.read"), amount);
    const copy = yield* resolveEmailCopy(snapshot);
    const preview = { ...previewOf(value_1), subject: copy.subject };
    return copy.body === null ? preview : { ...preview, body: copy.body };
  },
  (_) => fxDryRun(_),
  (_) => orUnavailable(_),
);
