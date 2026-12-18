/**
 * Server-side read projections for `Documents`, `Templates`, and `PublicShareLinks`:
 * - Canonical `variableSymbol` (stored override or `Numbering.variableSymbol`, last 10 digits)
 *   and `paymentQr` (SPAYD for CZK, EPC for EUR, rule D12) using the outstanding balance
 *   (`outstandingOf`, omitting QR for drafts/cancelled/paid/credited, flow 8.3) shared across
 *   HTTP, MCP, Share, and PDF.
 * - Frozen delivery snapshot attachment (`attachDeliverySnapshot` / `readDeliverySnapshot`) and
 *   SQL transactional projection helper (`projectDocumentFromSql`) used by `DeliveriesRepoSql`
 *   (J3) and `CoreStoreSql` (C3).
 * - Revision-aware reconstruction from audit history (propagating `StoreUnavailable`, never
 *   substituting newer edited fields on read failure).
 * - Explicit template signal (`ExplicitPdfTemplate`) so `DocumentRendererLive` resolves the
 *   workspace default `pdfTemplate` AFTER core authorization (R1a) for Member and Export
 *   callers while honoring explicit overrides and frozen delivery templates.
 * - Canonical PDF cache key including both document revision and workspace revision (core-ports §5.5, W7).
 */

import { PDF_RENDERER_VERSION } from "@kvitbit/adapters/pdf";
import { type PaymentQrPayload, forDocument as qrForDocument } from "@kvitbit/adapters/qr";
import {
  CoreStore,
  DocumentsModule,
  DocumentsRepo,
  makeRequestOutcome,
  ShareLinksRepo,
  type StoreUnavailable,
} from "@kvitbit/core";
import { Numbering } from "@kvitbit/core/engines";
import {
  type AuditEntry,
  type Caller,
  type CurrencyCode,
  DeliveryId,
  type DocumentId,
  type DocumentRelation,
  Documents,
  type DocumentView,
  ImageRef,
  type IsoDate,
  type Locale,
  PdfTemplate,
  PublicShareLinks,
  type SharedDocumentView,
  Templates,
  Unavailable,
  VatBreakdown,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { BlobKey, RequestOutcome } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";

const ZERO = BigDecimal.fromStringUnsafe("0");
const DELIVERY_SNAPSHOT_SYMBOL = Symbol.for("kvitbit/server/DeliveryRenderSnapshot");
const LEGACY_DELIVERY_SYMBOL = Symbol.for("kvitbit/server/LegacyDeliveryView");

const DeliveryRenderSnapshot = Schema.Struct({
  variableSymbol: Schema.NullOr(Schema.String),
  orderNumber: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  amountDue: Schema.BigDecimal,
  template: PdfTemplate,
  branding: Schema.optional(
    Schema.Struct({
      workspaceRevision: Schema.Finite,
      accentColor: Schema.String,
      footerText: Schema.NullOr(Schema.String),
      logo: Schema.NullOr(ImageRef),
      stamp: Schema.NullOr(ImageRef),
    }),
  ),
});
export type DeliveryRenderSnapshot = typeof DeliveryRenderSnapshot.Type;
export type DeliveryBrandingSnapshot = NonNullable<DeliveryRenderSnapshot["branding"]>;

/** Attaches frozen J3 delivery snapshot metadata as a non-enumerable symbol on `view`. */
export const attachDeliverySnapshot: {
  (snapshot: DeliveryRenderSnapshot): (view: DocumentView) => DocumentView;
  (view: DocumentView, snapshot: DeliveryRenderSnapshot): DocumentView;
} = Fn.dual(2, (view: DocumentView, snapshot: DeliveryRenderSnapshot): DocumentView => {
  Object.defineProperty(view, DELIVERY_SNAPSHOT_SYMBOL, {
    value: snapshot,
    enumerable: false,
    configurable: true,
    writable: false,
  });
  return view;
});

/** Validates attached delivery metadata before callers can fall back to live document data. */
export const readDeliverySnapshot = (view: DocumentView): DeliveryRenderSnapshot | undefined => {
  if (!(DELIVERY_SNAPSHOT_SYMBOL in view)) return;
  const snapshot = view[DELIVERY_SNAPSHOT_SYMBOL];
  Schema.asserts(DeliveryRenderSnapshot, snapshot);
  return snapshot;
};

const LegacyDeliveryInfo = Schema.Struct({
  deliveryId: DeliveryId,
  workspaceId: WorkspaceId,
});
type LegacyDeliveryInfo = typeof LegacyDeliveryInfo.Type;

/** Marks a delivery `view` decoded from a legacy row that lacked `__snapshot`. */
export const markLegacyDeliveryView: {
  (info: LegacyDeliveryInfo): (view: DocumentView) => DocumentView;
  (view: DocumentView, info: LegacyDeliveryInfo): DocumentView;
} = Fn.dual(2, (view: DocumentView, info: LegacyDeliveryInfo): DocumentView => {
  Object.defineProperty(view, LEGACY_DELIVERY_SYMBOL, {
    value: info,
    enumerable: false,
    configurable: true,
    writable: false,
  });
  return view;
});

/** Returns legacy delivery metadata when `view` came from a legacy row without frozen `__snapshot`. */
export const readLegacyDeliveryInfo = (view: DocumentView): LegacyDeliveryInfo | undefined => {
  if (!(LEGACY_DELIVERY_SYMBOL in view)) return;
  const legacy = view[LEGACY_DELIVERY_SYMBOL];
  Schema.asserts(LegacyDeliveryInfo, legacy);
  return legacy;
};

/**
 * Signals whether the caller explicitly specified a `template` override on `Documents.pdf`.
 * Absent or `false` lets `DocumentRendererLive` apply the workspace default `pdfTemplate`
 * after core authorization (R1a), covering Member and Export callers uniformly.
 */
export class ExplicitPdfTemplate extends Context.Service<ExplicitPdfTemplate, boolean>()(
  "@kvitbit/server/projections/documents/ExplicitPdfTemplate",
) {}

const sha256HexSync = (value: string): string =>
  new Bun.CryptoHasher("sha256").update(value).digest("hex");

/**
 * Resolves the canonical variable symbol: the stored value when non-empty, otherwise
 * `Numbering.variableSymbol(number)` (last 10 digits of the document number, core-ports §5.2).
 */
export const resolveVariableSymbol: {
  (
    documentNumber: string | null,
  ): (storedVariableSymbol: string | null | undefined) => string | null;
  (storedVariableSymbol: string | null | undefined, documentNumber: string | null): string | null;
} = Fn.dual(
  2,
  (
    storedVariableSymbol: string | null | undefined,
    documentNumber: string | null,
  ): string | null => {
    if (storedVariableSymbol !== undefined && storedVariableSymbol !== null) {
      const trimmed = Str.trim(storedVariableSymbol);
      if (trimmed.length > 0) return trimmed;
    }
    return documentNumber === null ? null : Numbering.variableSymbol(documentNumber);
  },
);

export interface DocumentPaymentQrInput {
  readonly kind: DocumentView["kind"];
  readonly status: DocumentView["status"];
  readonly number: string | null;
  readonly currency: CurrencyCode;
  readonly amount: BigDecimal.BigDecimal;
  readonly issuer: DocumentsModule.IssuerSnapshotRecord;
  readonly variableSymbol?: string | null | undefined;
  readonly dueOn: IsoDate | null;
}

/**
 * Computes the canonical payment QR payload (core-ports D12 & §5.2) shared across
 * HTTP, MCP, Public Share, Editor preview/drafts, and PDF rendering.
 */
export const computeDocumentPaymentQr = (
  input: DocumentPaymentQrInput,
): PaymentQrPayload | null => {
  if (input.status === "cancelled") return null;
  const variableSymbol = resolveVariableSymbol(input.variableSymbol, input.number);
  const res = qrForDocument({
    kind: input.kind,
    status: input.status,
    currency: input.currency,
    amount: input.amount,
    bankAccount: input.issuer.bankAccount,
    recipientName: input.issuer.name,
    message:
      input.number !== null && input.number !== "" ? `${input.kind} ${input.number}` : input.kind,
    variableSymbol,
    dueOn: input.dueOn,
  });
  return Result.isSuccess(res) ? res.success : null;
};

export interface ResolvedDocumentFields {
  readonly variableSymbol: string | null;
  readonly orderNumber: string | null;
  readonly note: string | null;
  readonly amountDue: BigDecimal.BigDecimal;
}

const nullableAuditText = Schema.decodeUnknownOption(Schema.String);
const VatBreakdownJson = Schema.toCodecJson(VatBreakdown);
const decodeTotals = Schema.decodeUnknownEffect(
  Schema.Union([Schema.fromJsonString(VatBreakdownJson), VatBreakdownJson]),
);
const IssuerSnapshotData = DocumentsModule.DocumentViewData.fields.issuer;

/**
 * Computes the exact frozen fields (`variableSymbol`, `orderNumber`, `note`, `amountDue`,
 * `paymentQr`) for a document inside an active SQL transaction. Used by `DeliveriesRepoSql`
 * (J3 enqueue snapshot) and `CoreStoreSql` (C3 request-log completion).
 */
export const projectDocumentFromSql = Effect.fn("projectDocumentFromSql")(function* (
  sql: SqlClient.SqlClient,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  view: {
    readonly kind: DocumentView["kind"];
    readonly status: DocumentView["status"];
    readonly number: string | null;
    readonly currency: CurrencyCode;
    readonly issuer: DocumentsModule.IssuerSnapshotRecord;
    readonly dueOn: IsoDate | null;
  },
) {
  const docRows = yield* sql<{
    readonly variable_symbol: string | null;
    readonly order_number: string | null;
    readonly note: string | null;
    readonly paid_amount: string;
    readonly vat_breakdown: unknown;
    readonly kind: DocumentView["kind"];
    readonly status: DocumentView["status"];
  }>`
      select
        variable_symbol,
        order_number,
        note,
        paid_amount::text as paid_amount,
        vat_breakdown,
        kind,
        status
      from documents
      where workspace_id = ${workspaceId} and id = ${documentId}
      limit 1
    `;
  const docRow = docRows[0];
  if (docRow === undefined) return;

  const relRows = yield* sql<{
    readonly to_document_id: DocumentId;
    readonly relation: DocumentRelation;
  }>`
      select to_document_id, relation
      from document_relations
      where workspace_id = ${workspaceId} and from_document_id = ${documentId}
    `;
  const creditIds = Arr.map(
    Arr.filter(relRows, (r) => r.relation === "corrected_by"),
    (r) => r.to_document_id,
  );
  const creditRows =
    creditIds.length === 0
      ? []
      : yield* sql<{ readonly vat_breakdown: unknown }>`
            select vat_breakdown
            from documents
            where workspace_id = ${workspaceId} and id in ${sql.in(creditIds)}
          `;

  let amountDue = ZERO;
  if (docRow.status !== "draft" || docRow.kind === "invoice" || docRow.kind === "proforma") {
    const totals = yield* decodeTotals(docRow.vat_breakdown).pipe(Effect.orDie);
    if (docRow.status === "draft") {
      amountDue = totals.gross.amount;
    } else {
      const credits = yield* Effect.forEach(
        creditRows,
        (row) =>
          decodeTotals(row.vat_breakdown).pipe(
            Effect.map((creditTotals) => ({ totals: creditTotals })),
          ),
        { concurrency: 1 },
      ).pipe(Effect.orDie);
      amountDue = DocumentsModule.outstandingOf(
        {
          kind: docRow.kind,
          status: docRow.status,
          paidAmount: BigDecimal.fromStringUnsafe(docRow.paid_amount),
          totals,
          links: Arr.map(relRows, (row) => ({ relation: row.relation, id: row.to_document_id })),
        },
        credits,
      );
    }
  }
  const variableSymbol = resolveVariableSymbol(docRow.variable_symbol, view.number);
  const paymentQr = computeDocumentPaymentQr({
    kind: view.kind,
    status: view.status,
    number: view.number,
    currency: view.currency,
    amount: amountDue,
    issuer: view.issuer,
    variableSymbol,
    dueOn: view.dueOn,
  });
  return {
    variableSymbol,
    orderNumber: docRow.order_number,
    note: docRow.note,
    amountDue,
    paymentQr,
  };
});

type DocumentTextFields = Omit<ResolvedDocumentFields, "amountDue">;

const auditTextField = Schema.is(Schema.Literals(["variableSymbol", "orderNumber", "note"]));

const documentTextAtRevision = (
  fields: DocumentTextFields,
  entries: ReadonlyArray<AuditEntry>,
  revision: number,
): DocumentTextFields => {
  const result = { ...fields };
  const laterEdits = Fn.pipe(
    entries,
    Arr.filter(
      (entry) => entry.revision !== null && entry.revision > revision && entry.changes.length > 0,
    ),
    Arr.sort(Order.mapInput(Order.flip(Order.Number), (entry: AuditEntry) => entry.revision ?? 0)),
  );
  for (const entry of laterEdits) {
    for (const change of entry.changes) {
      if (auditTextField(change.path)) {
        result[change.path] = Option.getOrNull(nullableAuditText(change.before));
      }
    }
  }
  return result;
};

const currentAmountDue = Effect.fnUntraced(function* (
  workspaceId: WorkspaceId,
  record: DocumentsModule.DocumentRecord,
  documentsRepo: DocumentsRepo["Service"],
) {
  if (record.status === "draft") {
    return record.kind === "invoice" || record.kind === "proforma"
      ? record.totals.gross.amount
      : ZERO;
  }
  const creditIds = Arr.map(
    Arr.filter(record.links, (link) => link.relation === "corrected_by"),
    (link) => link.id,
  );
  const creditNotes =
    creditIds.length === 0 ? [] : yield* documentsRepo.getMany(workspaceId, creditIds);
  return DocumentsModule.outstandingOf(record, creditNotes);
});

const historicalAmountDue = (view: DocumentView) =>
  view.status === "cancelled" ||
  view.settlement === "paid" ||
  view.settlement === "overpaid" ||
  view.settlement === "credited"
    ? ZERO
    : view.totals.gross.amount;

/**
 * Resolves `variableSymbol`, `orderNumber`, `note`, and `amountDue` for `view` as of
 * `view.revision`. Propagates `StoreUnavailable` on failed credit or audit lookups so callers
 * never emit stale/inflated payment instructions or cache incomplete PDFs.
 */
export const resolveDocumentFieldsAtRevision = (params: {
  readonly workspaceId: WorkspaceId;
  readonly view: DocumentView;
  readonly record: DocumentsModule.DocumentRecord;
  readonly documentsRepo: DocumentsRepo["Service"];
  readonly coreStore?: CoreStore["Service"] | undefined;
}): Effect.Effect<ResolvedDocumentFields, StoreUnavailable> =>
  Effect.gen(function* () {
    const { workspaceId, view, record, documentsRepo, coreStore } = params;
    const { variableSymbol, orderNumber, note } = record;
    const fields = { variableSymbol, orderNumber, note };
    if (record.revision === view.revision) {
      const amountDue = yield* currentAmountDue(workspaceId, record, documentsRepo);
      return { ...fields, amountDue };
    }
    if (coreStore === undefined) {
      return {
        variableSymbol: resolveVariableSymbol(null, view.number),
        orderNumber: null,
        note: null,
        amountDue: historicalAmountDue(view),
      };
    }
    const entries = yield* coreStore.audit.history(workspaceId, {
      entity: "Document",
      id: record.id,
    });
    return {
      ...documentTextAtRevision(fields, entries, view.revision),
      amountDue: historicalAmountDue(view),
    };
  });

const qrAmountForDocument = (view: DocumentView, amountDue?: BigDecimal.BigDecimal) => {
  if (amountDue !== undefined) return amountDue;
  if (
    view.settlement === "paid" ||
    view.settlement === "overpaid" ||
    view.settlement === "credited"
  ) {
    return ZERO;
  }
  return view.totals.gross.amount;
};

/** Enriches a `DocumentView` with the canonical `paymentQr` if not already populated. */
const enrichDocumentView = (
  view: DocumentView,
  storedVariableSymbol?: string | null,
  amountDue?: BigDecimal.BigDecimal,
): DocumentView => {
  if (view.paymentQr !== null || view.status === "cancelled") return view;
  const issuer = view.issuer;
  Schema.asserts(IssuerSnapshotData, issuer);
  const amount = qrAmountForDocument(view, amountDue);
  const paymentQr = computeDocumentPaymentQr({
    kind: view.kind,
    status: view.status,
    number: view.number,
    currency: view.totals.gross.currency,
    amount,
    issuer,
    variableSymbol: storedVariableSymbol,
    dueOn: view.dates.dueOn,
  });
  return paymentQr === null ? view : { ...view, paymentQr };
};

/** Enriches a `SharedDocumentView` with the canonical `paymentQr` using `view.amountDue` (flow 8.3). */
const enrichSharedDocumentView = (
  view: SharedDocumentView,
  storedVariableSymbol?: string | null,
): SharedDocumentView => {
  if (view.paymentQr !== null || view.status !== "issued") return view;
  const issuer = view.issuer;
  Schema.asserts(IssuerSnapshotData, issuer);
  const number = view.number.length > 0 ? view.number : null;
  const paymentQr = computeDocumentPaymentQr({
    kind: view.kind,
    status: view.status,
    number,
    currency: view.amountDue.currency,
    amount: view.amountDue.amount,
    issuer,
    variableSymbol: storedVariableSymbol,
    dueOn: view.dates.dueOn,
  });
  return paymentQr === null ? view : { ...view, paymentQr };
};

/**
 * Canonical `BlobStorage` cache key for rendered document PDFs (core-ports §5.5, D3, W7).
 * Includes both document revision and workspace revision so edits and branding changes invalidate.
 */
export const documentPdfCacheKey = (params: {
  readonly workspaceId: WorkspaceId;
  readonly documentId: DocumentId;
  readonly documentRevision: number;
  readonly workspaceRevision: number;
  readonly template: PdfTemplate;
  readonly language: Locale;
  readonly correctionReference?: IsoDate | undefined;
}): BlobKey => {
  const variant =
    params.correctionReference === undefined
      ? params.language
      : `${params.language}-original-${params.correctionReference}`;
  return BlobKey.make(
    `pdf/${params.workspaceId}/${params.documentId}/${params.documentRevision}/${params.workspaceRevision}/${params.template}/${PDF_RENDERER_VERSION}/${variant}.pdf`,
  );
};

const toDbUnavailable = () => Unavailable.make({ dependency: "database" });

const getRequestOutcome = RequestOutcome.pipe(
  Effect.serviceOption,
  Effect.flatMap(Option.match({ onNone: () => makeRequestOutcome, onSome: Effect.succeed })),
);

const runKeyedProjection = <A extends object, E, R>(params: {
  readonly caller: Caller;
  readonly method: string;
  readonly requestKey: string | undefined;
  readonly hasSqlRequestLog: boolean;
  readonly memoryReplays: Map<string, A>;
  readonly identityOf: (value: A) => string;
  readonly execute: Effect.Effect<A, E, R>;
  readonly project: (value: A, wasReplayed: boolean) => Effect.Effect<A, Unavailable>;
}): Effect.Effect<A, E | Unavailable, R> => {
  const {
    caller,
    method,
    requestKey,
    hasSqlRequestLog,
    memoryReplays,
    identityOf,
    execute,
    project,
  } = params;
  if (requestKey === undefined) {
    return execute.pipe(Effect.flatMap((val) => project(val, false)));
  }
  return Effect.gen(function* () {
    const outcome = yield* getRequestOutcome;
    const raw = yield* Effect.provideService(execute, RequestOutcome, outcome);
    const wasReplayed = yield* outcome.replayed;
    if (wasReplayed && hasSqlRequestLog) return raw;

    const cacheKey =
      caller._tag === "Member" && !hasSqlRequestLog
        ? `${caller.workspaceId}:${method}:${requestKey}:${identityOf(raw)}`
        : undefined;
    if (wasReplayed && cacheKey !== undefined) {
      const cached = memoryReplays.get(cacheKey);
      if (cached !== undefined) return cached;
    }
    const projected = yield* project(raw, wasReplayed);
    if (cacheKey !== undefined) {
      memoryReplays.set(cacheKey, projected);
    }
    return projected;
  });
};

const projectMemberDocumentView = (
  caller: Caller,
  view: DocumentView,
  documentsRepo: DocumentsRepo["Service"],
  coreStore: CoreStore["Service"],
  hasSqlRequestLog: boolean,
  wasReplayed = false,
): Effect.Effect<DocumentView, Unavailable> =>
  Effect.gen(function* () {
    if (
      view.paymentQr !== null ||
      view.status === "cancelled" ||
      view.kind === "credit_note" ||
      view.kind === "payment_tax_document" ||
      !BigDecimal.isPositive(view.totals.gross.amount)
    ) {
      return view;
    }
    const currency = view.totals.gross.currency;
    const issuer = view.issuer;
    Schema.asserts(IssuerSnapshotData, issuer);
    const iban = issuer.bankAccount?.iban ?? null;
    if ((currency !== "CZK" && currency !== "EUR") || iban === null || Str.trim(iban) === "") {
      return view;
    }
    if (wasReplayed && hasSqlRequestLog) return view;
    const outcomeOpt = yield* Effect.serviceOption(RequestOutcome);
    if (Option.isSome(outcomeOpt)) {
      const outcomeReplayed = yield* outcomeOpt.value.replayed;
      // CoreStoreSql already persisted the complete projected result (including valid null).
      if (outcomeReplayed && hasSqlRequestLog) return view;
    }
    if (caller._tag !== "Member") {
      return enrichDocumentView(view, null);
    }
    const record = yield* documentsRepo.get(caller.workspaceId, view.id).pipe(
      Effect.catchTag("NotFound", () => Effect.undefined),
      Effect.mapError(toDbUnavailable),
    );
    if (record === undefined) {
      return enrichDocumentView(view, null);
    }
    const fields = yield* resolveDocumentFieldsAtRevision({
      workspaceId: caller.workspaceId,
      view,
      record,
      documentsRepo,
      coreStore,
    }).pipe(Effect.mapError(toDbUnavailable));
    return enrichDocumentView(view, fields.variableSymbol, fields.amountDue);
  });

type ProjectDocumentView = (
  caller: Caller,
  view: DocumentView,
  wasReplayed?: boolean,
) => Effect.Effect<DocumentView, Unavailable>;

type CancelResult = Effect.Success<ReturnType<Documents["Service"]["cancel"]>>;

const viewIdentity = (view: DocumentView) => `${view.id}:${view.revision}`;

const cancelIdentity = ({ document, creditNote }: CancelResult) =>
  `${viewIdentity(document)}:${creditNote === null ? "none" : viewIdentity(creditNote)}`;

const projectCancellation = Effect.fn("Documents.projectCancellation")(function* (
  projectView: ProjectDocumentView,
  caller: Caller,
  result: CancelResult,
  wasReplayed: boolean,
) {
  const document = yield* projectView(caller, result.document, wasReplayed);
  const creditNote =
    result.creditNote === null ? null : yield* projectView(caller, result.creditNote, wasReplayed);
  return { document, creditNote };
});

const projectKeyedDocumentWrites = (
  baseDocuments: Documents["Service"],
  projectView: ProjectDocumentView,
  hasSqlRequestLog: boolean,
): Pick<
  Documents["Service"],
  "createDraft" | "issue" | "cancel" | "correct" | "issueFinalInvoice"
> => {
  const memoryViewReplays = new Map<string, DocumentView>();
  const memoryCancelReplays = new Map<string, CancelResult>();

  const projectKeyedView = <E>(
    caller: Caller,
    method: string,
    requestKey: string | undefined,
    execute: Effect.Effect<DocumentView, E>,
  ) =>
    runKeyedProjection({
      caller,
      method,
      requestKey,
      hasSqlRequestLog,
      memoryReplays: memoryViewReplays,
      identityOf: viewIdentity,
      execute,
      project: (view, wasReplayed) => projectView(caller, view, wasReplayed),
    });

  return {
    createDraft: Effect.fn("Documents.createDraft")((caller, input, opts) =>
      projectKeyedView(
        caller,
        "createDraft",
        opts?.requestKey,
        baseDocuments.createDraft(caller, input, opts),
      ),
    ),
    issue: Effect.fn("Documents.issue")((caller, from, opts) =>
      projectKeyedView(caller, "issue", opts?.requestKey, baseDocuments.issue(caller, from, opts)),
    ),
    cancel: Effect.fn("Documents.cancel")((caller, id, input, opts) =>
      runKeyedProjection({
        caller,
        method: "cancel",
        requestKey: opts?.requestKey,
        hasSqlRequestLog,
        memoryReplays: memoryCancelReplays,
        identityOf: cancelIdentity,
        execute: baseDocuments.cancel(caller, id, input, opts),
        project: (result, wasReplayed) =>
          projectCancellation(projectView, caller, result, wasReplayed),
      }),
    ),
    correct: Effect.fn("Documents.correct")((caller, id, input, opts) =>
      projectKeyedView(
        caller,
        "correct",
        opts?.requestKey,
        baseDocuments.correct(caller, id, input, opts),
      ),
    ),
    issueFinalInvoice: Effect.fn("Documents.issueFinalInvoice")((caller, proforma, input, opts) =>
      projectKeyedView(
        caller,
        "issueFinalInvoice",
        opts?.requestKey,
        baseDocuments.issueFinalInvoice(caller, proforma, input, opts),
      ),
    ),
  };
};

const projectDocumentOperations = (
  baseDocuments: Documents["Service"],
  projectView: ProjectDocumentView,
): Pick<
  Documents["Service"],
  | "preview"
  | "edit"
  | "lock"
  | "unlock"
  | "previewFinalInvoice"
  | "previewCorrection"
  | "get"
  | "pdf"
> => ({
  preview: Effect.fn("Documents.preview")((caller, input) =>
    baseDocuments
      .preview(caller, input)
      .pipe(Effect.map((view) => enrichDocumentView(view, input.variableSymbol ?? null))),
  ),
  edit: Effect.fn("Documents.edit")((caller, id, patch, expectedRevision) =>
    baseDocuments
      .edit(caller, id, patch, expectedRevision)
      .pipe(Effect.flatMap((v) => projectView(caller, v))),
  ),
  lock: Effect.fn("Documents.lock")((caller, id) =>
    baseDocuments.lock(caller, id).pipe(Effect.flatMap((v) => projectView(caller, v))),
  ),
  unlock: Effect.fn("Documents.unlock")((caller, id, reason) =>
    baseDocuments.unlock(caller, id, reason).pipe(Effect.flatMap((v) => projectView(caller, v))),
  ),
  previewFinalInvoice: Effect.fn("Documents.previewFinalInvoice")((caller, proforma, input) =>
    baseDocuments
      .previewFinalInvoice(caller, proforma, input)
      .pipe(Effect.map((view) => enrichDocumentView(view, input?.patch?.variableSymbol ?? null))),
  ),
  previewCorrection: Effect.fn("Documents.previewCorrection")((caller, id, input) =>
    baseDocuments
      .previewCorrection(caller, id, input)
      .pipe(Effect.map((view) => enrichDocumentView(view, null))),
  ),
  get: Effect.fn("Documents.get")((caller, id) =>
    baseDocuments.get(caller, id).pipe(Effect.flatMap((view) => projectView(caller, view))),
  ),
  pdf: Effect.fn("Documents.pdf")((caller, id, opts) =>
    baseDocuments
      .pdf(caller, id, opts)
      .pipe(Effect.provideService(ExplicitPdfTemplate, opts?.template !== undefined)),
  ),
});

const ProjectedDocumentsLive: Layer.Layer<Documents, never, Documents | CoreStore | DocumentsRepo> =
  Layer.effect(
    Documents,
    Effect.gen(function* () {
      const baseDocuments = yield* Documents;
      const coreStore = yield* CoreStore;
      const documentsRepo = yield* DocumentsRepo;
      const sqlClient = yield* Effect.serviceOption(SqlClient.SqlClient);
      const hasSqlRequestLog = Option.isSome(sqlClient);
      const projectView: ProjectDocumentView = (caller, view, wasReplayed) =>
        projectMemberDocumentView(
          caller,
          view,
          documentsRepo,
          coreStore,
          hasSqlRequestLog,
          wasReplayed,
        );

      return Documents.of({
        ...baseDocuments,
        ...projectDocumentOperations(baseDocuments, projectView),
        ...projectKeyedDocumentWrites(baseDocuments, projectView, hasSqlRequestLog),
      });
    }),
  );

const ProjectedTemplatesLive: Layer.Layer<Templates, never, Templates | CoreStore | DocumentsRepo> =
  Layer.effect(
    Templates,
    Effect.gen(function* () {
      const baseTemplates = yield* Templates;
      const coreStore = yield* CoreStore;
      const documentsRepo = yield* DocumentsRepo;
      const sqlClient = yield* Effect.serviceOption(SqlClient.SqlClient);
      const hasSqlRequestLog = Option.isSome(sqlClient);
      const memoryReplays = new Map<string, DocumentView>();

      return Templates.of({
        ...baseTemplates,
        use: Effect.fn("Templates.use")((caller, template, input, opts) =>
          runKeyedProjection({
            caller,
            method: "templates.use",
            requestKey: opts?.requestKey,
            hasSqlRequestLog,
            memoryReplays,
            identityOf: (v) => `${v.id}:${v.revision}`,
            execute: baseTemplates.use(caller, template, input, opts),
            project: (view, wasReplayed) =>
              projectMemberDocumentView(
                caller,
                view,
                documentsRepo,
                coreStore,
                hasSqlRequestLog,
                wasReplayed,
              ),
          }),
        ),
      });
    }),
  );

const ProjectedPublicShareLinksLive: Layer.Layer<
  PublicShareLinks,
  never,
  PublicShareLinks | CoreStore | DocumentsRepo | ShareLinksRepo
> = Layer.effect(
  PublicShareLinks,
  Effect.gen(function* () {
    const baseShareLinks = yield* PublicShareLinks;
    const coreStore = yield* CoreStore;
    const documentsRepo = yield* DocumentsRepo;
    const shareLinksRepo = yield* ShareLinksRepo;

    return PublicShareLinks.of({
      ...baseShareLinks,
      open: Effect.fn("PublicShareLinks.open")((caller) =>
        baseShareLinks.open(caller).pipe(
          Effect.flatMap(
            Effect.fn("PublicShareLinks.projectOpen")(function* (view) {
              if (view.paymentQr !== null || view.status !== "issued") return view;
              let storedVariableSymbol: string | null = null;
              if (caller._tag === "ShareLinkVisitor") {
                const tokenHash = sha256HexSync(caller.token);
                const linkOpt = yield* coreStore.transaction(
                  shareLinksRepo.lockByTokenHash(tokenHash),
                );
                if (Option.isSome(linkOpt)) {
                  storedVariableSymbol = yield* documentsRepo
                    .get(linkOpt.value.workspaceId, linkOpt.value.documentId)
                    .pipe(
                      Effect.map((row) => row.variableSymbol),
                      Effect.catchTag("NotFound", () => Effect.succeed(null)),
                    );
                }
              }
              return enrichSharedDocumentView(view, storedVariableSymbol);
            }, Effect.mapError(toDbUnavailable)),
          ),
        ),
      ),
    });
  }),
);

/**
 * Wraps `Documents`, `Templates`, and `PublicShareLinks` with the server's canonical read
 * projections:
 * - populates `paymentQr` using the outstanding balance (`outstandingOf`, omitted for drafts
 *   and zero balances) and revision-aware `variableSymbol`;
 * - signals explicit template overrides on `Documents.pdf` without reading workspace state
 *   before core authorization (R1a).
 */
export const ServerDocumentProjectionsLive: Layer.Layer<
  Documents | Templates | PublicShareLinks,
  never,
  Documents | Templates | PublicShareLinks | CoreStore | DocumentsRepo | ShareLinksRepo
> = Layer.mergeAll(ProjectedDocumentsLive, ProjectedTemplatesLive, ProjectedPublicShareLinksLive);
