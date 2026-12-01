/**
 * Live PDF renderers (`DocumentRenderer`, `ReportPdfRenderer`, `BrandingPreview`) backed by
 * `@kvitbit/adapters/pdf` (templates D01-D11), `@kvitbit/adapters/qr` (SPAYD/EPC QR), and
 * Chromium at `KVITBIT_CHROMIUM_PATH` (default `/usr/bin/chromium`).
 */

import {
  type DocumentRenderModel,
  makeChromiumPdfEngine,
  PdfEngine,
  type RenderBranding,
  type RenderImage,
  type RenderLine,
  type RenderReference,
  type ReportCell,
  type ReportRenderModel,
  renderDocumentPdf,
  renderReportPdf,
} from "@kvitbit/adapters/pdf";
import {
  BrandingPreview,
  CoreStore,
  DocumentRenderer,
  DocumentsModule,
  DocumentsRepo,
  ReportPdfRenderer,
  type ReportsModule,
  type WorkspacesModule,
  WorkspacesRepo,
} from "@kvitbit/core";
import {
  CurrencyCode,
  type DocumentView,
  type ImageRef,
  IsoDate,
  type Money,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import { BlobKey, BlobStorage } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import type * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import {
  computeDocumentPaymentQr,
  type DeliveryBrandingSnapshot,
  type DeliveryRenderSnapshot,
  documentPdfCacheKey,
  ExplicitPdfTemplate,
  readDeliverySnapshot,
  readLegacyDeliveryInfo,
  resolveDocumentFieldsAtRevision,
  resolveVariableSymbol,
} from "../projections/documents";
import { PdfWiringConfigSchema } from "./config";

const DEFAULT_ACCENT = "#18181B";
const MAX_PDF_CACHE_BYTES = 25 * 1024 * 1024;
const isAllowedImageType = Schema.is(
  Schema.Literals(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]),
);

const concatBytes = (chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

interface LoadedBrandingImage {
  readonly image: RenderImage | null;
  /** False when a referenced image failed to load (e.g. transient storage error); blocks caching. */
  readonly complete: boolean;
}

const loadBrandingImage = Effect.fn("loadBrandingImage")(
  (
    blobs: BlobStorage["Service"],
    workspaceId: WorkspaceId,
    image: "logo" | "stamp",
    ref: ImageRef | null,
  ): Effect.Effect<LoadedBrandingImage> => {
    const mediaType = ref?.contentType;
    if (ref === null || !isAllowedImageType(mediaType)) {
      return Effect.succeed({ image: null, complete: true });
    }
    const key = BlobKey.make(`branding/${workspaceId}/${image}/${ref.sha256}`);
    return blobs.get(key).pipe(
      Effect.flatMap((stream) => Stream.runCollect(stream)),
      Effect.map(
        (chunks): LoadedBrandingImage => ({
          image: {
            mediaType,
            bytes: concatBytes(chunks),
          },
          complete: true,
        }),
      ),
      Effect.orElseSucceed(() => ({ image: null, complete: false })),
    );
  },
);

interface DocumentRenderContext {
  readonly branding?: RenderBranding | undefined;
  readonly variableSymbol?: string | null | undefined;
  readonly orderNumber?: string | null | undefined;
  readonly note?: string | null | undefined;
  readonly amountDue?: BigDecimal.BigDecimal | undefined;
  readonly paymentQr?: DocumentRenderModel["paymentQr"] | undefined;
  readonly correction?:
    | {
        readonly originalNumber: string;
        readonly originalIssuedOn: IsoDate;
        readonly reason: string;
      }
    | undefined;
}

interface ReportRenderContext {
  readonly workspace?: ReportRenderModel["workspace"] | undefined;
  readonly branding?: RenderBranding | undefined;
}

const formatAddressLines = (address: {
  readonly street?: string | null;
  readonly city?: string | null;
  readonly postalCode?: string | null;
  readonly country?: string | null;
}): ReadonlyArray<string> => {
  const cityLine = Fn.pipe(
    [address.postalCode ?? "", address.city ?? ""],
    Arr.map(Str.trim),
    Arr.filter(Str.isNonEmpty),
    Arr.join(" "),
  );
  return Arr.filter(
    [Str.trim(address.street ?? ""), cityLine, Str.trim(address.country ?? "")],
    Str.isNonEmpty,
  );
};

const buildReference = (
  view: DocumentView,
  context?: DocumentRenderContext,
): RenderReference | null => {
  if (view.kind === "payment_tax_document") {
    const proforma = Option.getOrUndefined(
      Arr.findFirst(view.related, (r) => r.relation === "advance_of"),
    );
    return {
      kind: "payment",
      receivedOn: view.dates.taxableSupplyOn ?? view.dates.issuedOn,
      proformaNumber: proforma?.number ?? null,
    };
  }
  if (view.kind === "credit_note" && context?.correction !== undefined) {
    return { kind: "correction", ...context.correction };
  }
  if (view.kind === "invoice") {
    const proformas = Arr.map(
      Arr.filter(
        view.related,
        (r) => r.relation === "advance_of" || r.relation === "final_invoice_for",
      ),
      (r) => r.number,
    );
    const ptds = Arr.map(
      Arr.filter(view.related, (r) => r.relation === "deducts"),
      (r) => r.number,
    );
    if (proformas.length > 0 || ptds.length > 0) {
      return {
        kind: "settlement",
        proformaNumbers: proformas,
        paymentTaxDocumentNumbers: ptds,
      };
    }
  }
  return null;
};

const resolveRenderPaymentQr = (
  view: DocumentView,
  issuer: typeof DocumentsModule.DocumentViewData.fields.issuer.Type,
  variableSymbol: string | null,
  context: DocumentRenderContext | undefined,
): DocumentRenderModel["paymentQr"] => {
  const qrAmount =
    context?.amountDue !== undefined
      ? context.amountDue
      : view.settlement === "paid" ||
          view.settlement === "overpaid" ||
          view.settlement === "credited"
        ? BigDecimal.fromStringUnsafe("0")
        : view.totals.gross.amount;
  return context?.paymentQr !== undefined
    ? context.paymentQr
    : (view.paymentQr ??
        computeDocumentPaymentQr({
          kind: view.kind,
          status: view.status,
          number: view.number,
          currency: view.totals.gross.currency,
          amount: qrAmount,
          issuer,
          variableSymbol,
          dueOn: view.dates.dueOn,
        }));
};

const renderLineOf = (
  line: DocumentsModule.LineViewData,
  pricesIncludeVat: boolean,
): RenderLine => {
  const isDeduction = line.deducts !== null;
  const grossTotal = !isDeduction
    ? undefined
    : pricesIncludeVat
      ? line.amount
      : line.deductedVat !== undefined && line.deductedVat !== null
        ? BigDecimal.sum(line.amount, line.deductedVat)
        : undefined;
  const base: RenderLine = {
    description: line.description,
    quantity: line.quantity,
    unit: line.unit,
    unitPrice: line.unitPrice,
    treatment: line.treatment,
    ratePercent: line.ratePercent,
    total: line.amount,
    role: isDeduction ? "deduction" : "item",
  };
  return grossTotal === undefined ? base : { ...base, grossTotal };
};

/** Maps a `DocumentView` to `@kvitbit/adapters/pdf`'s `DocumentRenderModel`. */
export const documentViewToRenderModel: {
  (context?: DocumentRenderContext): (view: DocumentView) => DocumentRenderModel;
  (view: DocumentView, context?: DocumentRenderContext): DocumentRenderModel;
} = Fn.dual(
  (args) => Predicate.hasProperty(args[0], "issuer"),
  (view: DocumentView, context?: DocumentRenderContext): DocumentRenderModel => {
    const { issuer, contact, lines: rawLines } = view;
    const { fields } = DocumentsModule.DocumentViewData;
    Schema.asserts(fields.issuer, issuer);
    Schema.asserts(fields.contact, contact);
    Schema.asserts(fields.lines, rawLines);

    const pricesIncludeVat = view.pricesIncludeVat ?? view.kind === "payment_tax_document";
    const lines: ReadonlyArray<RenderLine> = Arr.map(rawLines, (line) =>
      renderLineOf(line, pricesIncludeVat),
    );

    const branding: RenderBranding = context?.branding ?? {
      accentColor: DEFAULT_ACCENT,
      footerText: null,
      logo: null,
      stamp: null,
    };

    const variableSymbol = resolveVariableSymbol(context?.variableSymbol, view.number);
    const paymentQr = resolveRenderPaymentQr(view, issuer, variableSymbol, context);

    const model: DocumentRenderModel = {
      kind: view.kind,
      status: view.status,
      number: view.number,
      regime: issuer.regime,
      taxDocument: view.taxDocument,
      pricesIncludeVat,
      currency: view.totals.gross.currency,
      issuer: {
        name: issuer.name,
        addressLines: formatAddressLines(issuer.address),
        companyId: issuer.ico,
        vatId: issuer.dic,
        registerEntry: issuer.registerEntry,
        email: issuer.email,
        phone: issuer.phone,
      },
      customer: {
        name: contact.name,
        addressLines: formatAddressLines(contact.address),
        companyId: contact.ico,
        vatId: contact.dic,
      },
      dates: {
        issuedOn: view.dates.issuedOn,
        taxableSupplyOn: view.dates.taxableSupplyOn,
        dueOn: view.dates.dueOn,
      },
      paymentMethod: view.paymentMethod,
      bankAccount:
        issuer.bankAccount !== null
          ? {
              accountNumber: issuer.bankAccount.accountNumber,
              iban: issuer.bankAccount.iban,
              bic: issuer.bankAccount.bic,
            }
          : null,
      variableSymbol,
      orderNumber: context?.orderNumber ?? null,
      note: context?.note ?? null,
      reference: buildReference(view, context),
      lines,
      totals: view.totals,
      fx: view.fx,
      paymentQr,
      branding,
    };
    return view.statutoryNotes.length === 0
      ? model
      : {
          ...model,
          statutoryNotes: Arr.map(view.statutoryNotes, (note) => ({
            code: String(note.code),
            text: note.text,
          })),
        };
  },
);

const czk = (n: string): Money => ({
  amount: BigDecimal.fromStringUnsafe(n),
  currency: CurrencyCode.make("CZK"),
});

/** Builds a deterministic sample `DocumentRenderModel` for `Workspaces.previewBranding`. */
const brandingPreviewToRenderModel = (
  input: WorkspacesModule.BrandingPreviewInput,
  images?: {
    readonly logo?: RenderImage | null | undefined;
    readonly stamp?: RenderImage | null | undefined;
  },
): DocumentRenderModel => {
  const isCs = input.language === "cs";
  const unitPrice = BigDecimal.fromStringUnsafe("10000");
  const qty = BigDecimal.fromStringUnsafe("1");
  const rate = BigDecimal.fromStringUnsafe("21");
  const vatAmount = BigDecimal.fromStringUnsafe("2100");
  const grossAmount = BigDecimal.fromStringUnsafe("12100");

  return {
    kind: input.kind,
    status: "issued",
    number: "2026-0001",
    regime: "vat_payer",
    taxDocument: input.kind !== "proforma",
    pricesIncludeVat: false,
    currency: CurrencyCode.make("CZK"),
    issuer: {
      name: input.issuingEntity.name,
      addressLines: formatAddressLines(input.issuingEntity.address),
      companyId: input.issuingEntity.ico,
      vatId: input.issuingEntity.dic,
      registerEntry: input.issuingEntity.registerEntry,
      email: input.issuingEntity.email,
      phone: input.issuingEntity.phone,
    },
    customer: {
      name: isCs ? "Ukázkový odběratel s.r.o." : "Sample Customer Ltd.",
      addressLines: isCs
        ? ["Křižíkova 185/35", "186 00 Praha 8", "CZ"]
        : ["123 Sample Street", "110 00 Prague", "CZ"],
      companyId: "12345678",
      vatId: "CZ12345678",
    },
    dates: {
      issuedOn: IsoDate.make("2026-01-15"),
      taxableSupplyOn: input.kind === "proforma" ? null : IsoDate.make("2026-01-15"),
      dueOn: IsoDate.make("2026-01-29"),
    },
    paymentMethod: "bank_transfer",
    bankAccount: {
      accountNumber: "123456789/0100",
      iban: "CZ6508000000192000145399",
      bic: "GIBACZPX",
    },
    variableSymbol: "20260001",
    orderNumber: null,
    note: input.branding.footerText,
    reference: null,
    lines: [
      {
        description: isCs ? "Konzultační služby (ukázka)" : "Consulting services (sample)",
        quantity: qty,
        unit: isCs ? "ks" : "pcs",
        unitPrice,
        treatment: "standard",
        ratePercent: rate,
        total: unitPrice,
        role: "item",
      },
    ],
    totals: {
      buckets: [
        {
          treatment: "standard",
          ratePercent: rate,
          base: unitPrice,
          vat: vatAmount,
          gross: grossAmount,
          vatCzk: null,
        },
      ],
      net: czk("10000"),
      vat: czk("2100"),
      gross: czk("12100"),
      roundingAdjustment: czk("0"),
      vatCzk: null,
    },
    fx: null,
    paymentQr: null,
    branding: {
      accentColor: input.branding.accentColor,
      footerText: input.branding.footerText,
      logo: images?.logo ?? null,
      stamp: images?.stamp ?? null,
    },
  };
};

/** Maps `ReportPdfInput` (all 6 report kinds) to `ReportRenderModel` (D11). */
const reportPdfInputToRenderModel = (
  input: ReportsModule.ReportPdfInput,
  generatedAtIso: string,
  context?: ReportRenderContext,
): ReportRenderModel => {
  const isCs = input.locale === "cs";
  const view = input.view;
  const periodLabel = `${view.period.from} – ${view.period.to}`;
  const base = {
    workspace: context?.workspace ?? { name: input.workspaceId, companyId: null, vatId: null },
    branding: context?.branding ?? {
      accentColor: DEFAULT_ACCENT,
      footerText: null,
      logo: null,
      stamp: null,
    },
    periodLabel,
    generatedAt: generatedAtIso,
    footerNote: null,
  };

  switch (view.report) {
    case "revenue":
      return {
        ...base,
        title: isCs ? "Přehled výnosů" : "Revenue report",
        kpis: [
          { label: isCs ? "Základ" : "Net", value: view.totals.net },
          { label: isCs ? "DPH" : "VAT", value: view.totals.vat },
          { label: isCs ? "Celkem" : "Gross", value: view.totals.gross, emphasis: true },
        ],
        table: {
          columns: [
            { label: isCs ? "Skupina" : "Group", align: "left" },
            { label: isCs ? "Počet" : "Count", align: "right" },
            { label: isCs ? "Základ" : "Net", align: "right" },
            { label: isCs ? "DPH" : "VAT", align: "right" },
            { label: isCs ? "Celkem" : "Gross", align: "right" },
          ],
          rows: Arr.map(view.rows, (r) => ({
            cells: [
              { text: r.label ?? r.key },
              { count: r.count },
              { money: r.net },
              { money: r.vat },
              { money: r.gross },
            ] satisfies ReadonlyArray<ReportCell>,
          })),
        },
        total: { label: isCs ? "Celkem" : "Total", value: view.totals.gross },
      };

    case "expenses":
      return {
        ...base,
        title: isCs ? "Přehled nákladů" : "Expenses report",
        kpis: [
          { label: isCs ? "Základ" : "Net", value: view.totals.net },
          { label: isCs ? "DPH" : "VAT", value: view.totals.vat },
          { label: isCs ? "Celkem" : "Gross", value: view.totals.gross, emphasis: true },
        ],
        table: {
          columns: [
            { label: isCs ? "Skupina" : "Group", align: "left" },
            { label: isCs ? "Počet" : "Count", align: "right" },
            { label: isCs ? "Základ" : "Net", align: "right" },
            { label: isCs ? "DPH" : "VAT", align: "right" },
            { label: isCs ? "Celkem" : "Gross", align: "right" },
          ],
          rows: Arr.map(view.rows, (r) => ({
            cells: [
              { text: r.label ?? r.key },
              { count: r.count },
              { money: r.net },
              { money: r.vat },
              { money: r.gross },
            ] satisfies ReadonlyArray<ReportCell>,
          })),
        },
        total: { label: isCs ? "Celkem" : "Total", value: view.totals.gross },
      };

    case "profit":
      return {
        ...base,
        title: isCs ? "Výsledovka" : "Profit report",
        kpis: [
          { label: isCs ? "Výnosy" : "Revenue", value: view.totals.revenue },
          { label: isCs ? "Náklady" : "Expenses", value: view.totals.expenses },
          { label: isCs ? "Zisk" : "Profit", value: view.totals.profit, emphasis: true },
        ],
        table: {
          columns: [
            { label: isCs ? "Měsíc" : "Month", align: "left" },
            { label: isCs ? "Výnosy" : "Revenue", align: "right" },
            { label: isCs ? "Náklady" : "Expenses", align: "right" },
            { label: isCs ? "Zisk" : "Profit", align: "right" },
          ],
          rows: Arr.map(view.rows, (r) => ({
            cells: [
              { text: r.month },
              { money: r.revenue },
              { money: r.expenses },
              { money: r.profit },
            ] satisfies ReadonlyArray<ReportCell>,
          })),
        },
        total: { label: isCs ? "Zisk celkem" : "Total profit", value: view.totals.profit },
      };

    case "cashflow":
      return {
        ...base,
        title: isCs ? "Cashflow" : "Cashflow report",
        kpis: [
          { label: isCs ? "Příjmy" : "Inflow", value: view.totals.in },
          { label: isCs ? "Výdaje" : "Outflow", value: view.totals.out },
          { label: isCs ? "Čistý tok" : "Net", value: view.totals.net, emphasis: true },
        ],
        table: {
          columns: [
            { label: isCs ? "Období" : "Period", align: "left" },
            { label: isCs ? "Příjmy" : "Inflow", align: "right" },
            { label: isCs ? "Výdaje" : "Outflow", align: "right" },
            { label: isCs ? "Čistý tok" : "Net", align: "right" },
          ],
          rows: Arr.map(view.points, (p) => ({
            cells: [
              { text: p.month },
              { money: p.in },
              { money: p.out },
              { money: p.net },
            ] satisfies ReadonlyArray<ReportCell>,
          })),
        },
        total: { label: isCs ? "Čistý tok celkem" : "Total net", value: view.totals.net },
      };

    case "receivables":
      return {
        ...base,
        title: isCs ? "Pohledávky" : "Receivables aging",
        kpis: [
          { label: isCs ? "Celkem" : "Total", value: view.total, emphasis: true },
          { label: isCs ? "Po splatnosti" : "Overdue", value: view.overdue.total },
        ],
        table: {
          columns: [
            { label: isCs ? "Pásmo" : "Bucket", align: "left" },
            { label: isCs ? "Počet" : "Count", align: "right" },
            { label: isCs ? "Částka" : "Amount", align: "right" },
          ],
          rows: Arr.map(view.buckets, (b) => ({
            cells: [
              { text: b.bucket },
              { count: b.count },
              { money: b.total },
            ] satisfies ReadonlyArray<ReportCell>,
          })),
        },
        total: { label: isCs ? "Pohledávky celkem" : "Total receivables", value: view.total },
      };

    case "vat_summary":
      return {
        ...base,
        title: isCs ? "Podklady k DPH" : "VAT summary",
        kpis: [
          { label: isCs ? "DPH na výstupu" : "Output VAT", value: view.totals.output },
          { label: isCs ? "DPH na vstupu" : "Input VAT", value: view.totals.input },
          { label: isCs ? "K úhradě" : "Payable", value: view.totals.payable, emphasis: true },
        ],
        table: {
          columns: [
            { label: isCs ? "Typ" : "Direction", align: "left" },
            { label: isCs ? "Měsíc" : "Month", align: "left" },
            { label: isCs ? "Režim" : "Treatment", align: "left" },
            { label: isCs ? "Základ" : "Base", align: "right" },
            { label: isCs ? "DPH" : "VAT", align: "right" },
          ],
          rows: [
            ...Arr.map(view.output, (l) => ({
              cells: [
                { text: isCs ? "Výstup" : "Output" },
                { text: l.month },
                { text: l.treatment },
                { money: l.base },
                { money: l.vat },
              ] satisfies ReadonlyArray<ReportCell>,
            })),
            ...Arr.map(view.input, (l) => ({
              cells: [
                { text: isCs ? "Vstup" : "Input" },
                { text: l.month },
                { text: l.treatment },
                { money: l.base },
                { money: l.vat },
              ] satisfies ReadonlyArray<ReportCell>,
              tone: "deduction" as const,
            })),
          ],
        },
        total: { label: isCs ? "DPH k úhradě" : "VAT payable", value: view.totals.payable },
      };
  }
};

/** Live `PdfEngine` using Chromium at `KVITBIT_CHROMIUM_PATH` (default `/usr/bin/chromium`). */
const PdfEngineLive: Layer.Layer<PdfEngine, Config.ConfigError> = Layer.effect(
  PdfEngine,
  Effect.flatMap(PdfWiringConfigSchema, ({ chromiumPath }) =>
    makeChromiumPdfEngine({ executablePath: chromiumPath }).pipe(Effect.orDie),
  ),
);

interface DocumentRenderServices {
  readonly blobs: BlobStorage["Service"] | undefined;
  readonly documents: DocumentsRepo["Service"] | undefined;
  readonly workspaces: WorkspacesRepo["Service"] | undefined;
  readonly coreStore: CoreStore["Service"] | undefined;
  readonly sql: SqlClient.SqlClient | undefined;
}

const resolveWorkspaceId = Effect.fn("DocumentRenderer.resolveWorkspaceId")(function* (
  sql: SqlClient.SqlClient | undefined,
  documentId: DocumentView["id"],
) {
  if (sql === undefined) return;
  const rows = yield* sql<{ readonly workspace_id: WorkspaceId }>`
    SELECT workspace_id FROM documents WHERE id = ${documentId} LIMIT 1
  `.pipe(Effect.orElseSucceed((): ReadonlyArray<{ readonly workspace_id: WorkspaceId }> => []));
  return rows[0]?.workspace_id;
});

const getRenderWorkspace = (
  workspaces: WorkspacesRepo["Service"] | undefined,
  workspaceId: WorkspaceId | undefined,
) =>
  workspaces !== undefined && workspaceId !== undefined
    ? workspaces.getWorkspace(workspaceId).pipe(Effect.orElseSucceed(() => undefined))
    : Effect.undefined;

const getRenderRecord = (
  documents: DocumentsRepo["Service"] | undefined,
  workspaceId: WorkspaceId | undefined,
  view: DocumentView,
) =>
  documents !== undefined && workspaceId !== undefined
    ? documents.get(workspaceId, view.id).pipe(
        Effect.catchTag("NotFound", () => Effect.undefined),
        Effect.orDie,
      )
    : Effect.undefined;

const loadCorrection = Effect.fnUntraced(function* (
  documents: DocumentsRepo["Service"] | undefined,
  workspaceId: WorkspaceId | undefined,
  creditRecord: DocumentsModule.DocumentRecord | undefined,
) {
  const originalLink = Arr.findFirst(
    creditRecord?.links ?? [],
    (link) => link.relation === "corrects",
  );
  const originalId = Option.getOrUndefined(originalLink)?.id;
  if (
    creditRecord === undefined ||
    workspaceId === undefined ||
    originalId === undefined ||
    documents === undefined
  ) {
    return yield* Effect.die(new Error("Credit Note correction reference is unavailable"));
  }
  // An unavailable original cannot be replaced by the Credit Note's own date.
  const original = yield* documents.get(workspaceId, originalId).pipe(Effect.orDie);
  const originalNumber = creditRecord.correctedNumber ?? original.number;
  if (originalNumber === null) {
    return yield* Effect.die(new Error("Credit Note original document has no number"));
  }
  return {
    originalNumber,
    originalIssuedOn: original.issuedOn,
    reason: creditRecord.reason ?? "",
  };
});

const readPdfCache = (blobs: BlobStorage["Service"], key: BlobKey) =>
  blobs.get(key).pipe(
    Effect.flatMap((stream) => Stream.runCollect(stream)),
    Effect.map((chunks) => Option.some(concatBytes(chunks))),
    Effect.orElseSucceed(() => Option.none()),
  );

const writePdfCache = (blobs: BlobStorage["Service"], key: BlobKey, bytes: Uint8Array) =>
  blobs
    .put(key, Stream.succeed(bytes), {
      contentType: "application/pdf",
      maxBytes: MAX_PDF_CACHE_BYTES,
    })
    .pipe(Effect.ignore);

const resolveRenderFields = Effect.fnUntraced(function* (
  services: DocumentRenderServices,
  workspaceId: WorkspaceId | undefined,
  view: DocumentView,
  snapshot: DeliveryRenderSnapshot | undefined,
  record: DocumentsModule.DocumentRecord | undefined,
) {
  if (snapshot !== undefined) {
    return {
      variableSymbol: snapshot.variableSymbol,
      orderNumber: snapshot.orderNumber,
      note: snapshot.note,
      amountDue: snapshot.amountDue,
    };
  }
  const { documents, coreStore } = services;
  if (workspaceId === undefined || record === undefined || documents === undefined) {
    return;
  }
  return yield* resolveDocumentFieldsAtRevision({
    workspaceId,
    view,
    record,
    documentsRepo: documents,
    coreStore,
  }).pipe(Effect.orDie);
});

type RenderBrandingSource = Pick<
  DeliveryBrandingSnapshot,
  "accentColor" | "footerText" | "logo" | "stamp"
>;

const loadDocumentBranding = Effect.fnUntraced(function* (
  blobs: BlobStorage["Service"] | undefined,
  workspaceId: WorkspaceId | undefined,
  source: RenderBrandingSource | undefined,
) {
  if (workspaceId === undefined || source === undefined) {
    return { branding: undefined, complete: true };
  }
  const [logo, stamp] =
    blobs !== undefined
      ? yield* Effect.all(
          [
            loadBrandingImage(blobs, workspaceId, "logo", source.logo),
            loadBrandingImage(blobs, workspaceId, "stamp", source.stamp),
          ],
          { concurrency: 1 },
        )
      : ([
          { image: null, complete: source.logo === null },
          { image: null, complete: source.stamp === null },
        ] as const);
  return {
    complete: logo.complete && stamp.complete,
    branding: {
      accentColor: source.accentColor,
      footerText: source.footerText,
      logo: logo.image,
      stamp: stamp.image,
    },
  };
});

const prepareDocumentRender = Effect.fnUntraced(function* (
  services: DocumentRenderServices,
  view: DocumentView,
  options: DocumentsModule.RenderOptions,
  knownWorkspaceId: WorkspaceId | undefined,
) {
  // Legacy queued deliveries cannot recover enqueue-time branding, template, or balance (J3).
  if (readLegacyDeliveryInfo(view) !== undefined) {
    return yield* Effect.die(
      new Error("delivery.snapshot_missing: legacy queued delivery missing frozen snapshot"),
    );
  }
  const workspaceId = knownWorkspaceId ?? (yield* resolveWorkspaceId(services.sql, view.id));
  const snapshot = readDeliverySnapshot(view);
  const explicitOpt = yield* Effect.serviceOption(ExplicitPdfTemplate);
  const isExplicit = Option.getOrElse(explicitOpt, () => false);
  const workspace = yield* getRenderWorkspace(services.workspaces, workspaceId);
  const template =
    snapshot !== undefined
      ? snapshot.template
      : isExplicit || options.template !== "classic" || workspace === undefined
        ? options.template
        : workspace.branding.pdfTemplate;
  return { workspaceId, snapshot, workspace, template };
});

const loadDocumentRenderInput = Effect.fnUntraced(function* (
  services: DocumentRenderServices,
  view: DocumentView,
  options: DocumentsModule.RenderOptions,
  knownWorkspaceId: WorkspaceId | undefined,
) {
  const prepared = yield* prepareDocumentRender(services, view, options, knownWorkspaceId);
  const { workspaceId } = prepared;
  const loadRecord = getRenderRecord(services.documents, workspaceId, view);
  const isCorrection = view.kind === "credit_note";
  const creditRecord = isCorrection ? yield* loadRecord : undefined;
  const correction = isCorrection
    ? yield* loadCorrection(services.documents, workspaceId, creditRecord)
    : undefined;
  const cache = documentCache(services.blobs, view, options, prepared, correction);
  return { prepared, loadRecord, creditRecord, correction, cache };
});

type DocumentRenderInput = Effect.Success<ReturnType<typeof loadDocumentRenderInput>>;

const buildDocumentModel = Effect.fnUntraced(function* (
  services: DocumentRenderServices,
  view: DocumentView,
  { prepared, loadRecord, creditRecord, correction }: DocumentRenderInput,
) {
  const { workspaceId, snapshot, workspace } = prepared;
  const record = creditRecord ?? (yield* loadRecord);
  const fields = yield* resolveRenderFields(services, workspaceId, view, snapshot, record);
  const { branding, complete } = yield* loadDocumentBranding(
    services.blobs,
    workspaceId,
    snapshot?.branding ?? workspace?.branding,
  );
  return {
    complete,
    model: documentViewToRenderModel(view, {
      branding,
      variableSymbol: fields?.variableSymbol,
      orderNumber: fields?.orderNumber,
      note: fields?.note,
      amountDue: fields?.amountDue,
      correction,
    }),
  };
});

const renderDocument = (
  engine: PdfEngine["Service"],
  services: DocumentRenderServices,
): DocumentRenderer["Service"]["render"] =>
  Effect.fn("DocumentRenderer.render")(function* (view, options, knownWorkspaceId) {
    const input = yield* loadDocumentRenderInput(services, view, options, knownWorkspaceId);
    const { cache } = input;
    if (cache !== undefined) {
      const cached = yield* readPdfCache(cache.blobs, cache.key);
      if (Option.isSome(cached)) return cached.value;
    }

    const { model, complete } = yield* buildDocumentModel(services, view, input);
    const bytes = yield* renderDocumentPdf(model, input.prepared.template, options.language).pipe(
      Effect.provideService(PdfEngine, engine),
      Effect.orDie,
    );
    if (complete && cache !== undefined) yield* writePdfCache(cache.blobs, cache.key, bytes);
    return bytes;
  });

type PreparedRender = Effect.Success<ReturnType<typeof prepareDocumentRender>>;

function documentCache(
  blobs: BlobStorage["Service"] | undefined,
  view: DocumentView,
  options: DocumentsModule.RenderOptions,
  { workspaceId, snapshot, workspace, template }: PreparedRender,
  correction: DocumentRenderContext["correction"],
) {
  const revision = snapshot?.branding?.workspaceRevision ?? workspace?.revision;
  if (blobs === undefined || workspaceId === undefined || revision === undefined) return;
  return {
    blobs,
    key: documentPdfCacheKey({
      workspaceId,
      documentId: view.id,
      documentRevision: view.revision,
      workspaceRevision: revision,
      template,
      language: options.language,
      correctionReference: correction?.originalIssuedOn,
    }),
  };
}

const DocumentRendererLive: Layer.Layer<DocumentRenderer, never, PdfEngine> = Layer.effect(
  DocumentRenderer,
  Effect.gen(function* () {
    const engine = yield* PdfEngine;
    const blobs = yield* Effect.serviceOption(BlobStorage);
    const documents = yield* Effect.serviceOption(DocumentsRepo);
    const workspaces = yield* Effect.serviceOption(WorkspacesRepo);
    const coreStore = yield* Effect.serviceOption(CoreStore);
    const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
    return DocumentRenderer.of({
      render: renderDocument(engine, {
        blobs: Option.getOrUndefined(blobs),
        documents: Option.getOrUndefined(documents),
        workspaces: Option.getOrUndefined(workspaces),
        coreStore: Option.getOrUndefined(coreStore),
        sql: Option.getOrUndefined(sql),
      }),
    });
  }),
);

const ReportPdfRendererLive: Layer.Layer<ReportPdfRenderer, never, PdfEngine> = Layer.effect(
  ReportPdfRenderer,
  Effect.gen(function* () {
    const engine = yield* PdfEngine;
    const workspacesRepoOpt = yield* Effect.serviceOption(WorkspacesRepo);
    const blobsOpt = yield* Effect.serviceOption(BlobStorage);

    return ReportPdfRenderer.of({
      render: Effect.fn("ReportPdfRenderer.render")(function* (input) {
        const now = yield* DateTime.now;
        const nowIso = DateTime.formatIso(now);
        const workspace = Option.isSome(workspacesRepoOpt)
          ? yield* workspacesRepoOpt.value
              .getWorkspace(input.workspaceId)
              .pipe(Effect.orElseSucceed(() => undefined))
          : undefined;
        let context: ReportRenderContext | undefined;
        if (workspace !== undefined) {
          const [logoResult, stampResult] = Option.isSome(blobsOpt)
            ? yield* Effect.all(
                [
                  loadBrandingImage(
                    blobsOpt.value,
                    input.workspaceId,
                    "logo",
                    workspace.branding.logo,
                  ),
                  loadBrandingImage(
                    blobsOpt.value,
                    input.workspaceId,
                    "stamp",
                    workspace.branding.stamp,
                  ),
                ],
                { concurrency: 1 },
              )
            : ([
                { image: null, complete: true },
                { image: null, complete: true },
              ] as const);
          context = {
            workspace: {
              name: workspace.issuingEntity.name,
              companyId: workspace.issuingEntity.ico,
              vatId: workspace.issuingEntity.dic,
            },
            branding: {
              accentColor: workspace.branding.accentColor,
              footerText: workspace.branding.footerText,
              logo: logoResult.image,
              stamp: stampResult.image,
            },
          };
        }
        return yield* renderReportPdf(
          reportPdfInputToRenderModel(input, nowIso, context),
          input.locale,
        ).pipe(Effect.provideService(PdfEngine, engine), Effect.orDie);
      }),
    });
  }),
);

const BrandingPreviewLive: Layer.Layer<BrandingPreview, never, PdfEngine> = Layer.effect(
  BrandingPreview,
  Effect.gen(function* () {
    const engine = yield* PdfEngine;
    const blobsOpt = yield* Effect.serviceOption(BlobStorage);

    return BrandingPreview.of({
      render: Effect.fn("BrandingPreview.render")(function* (input) {
        const [logoResult, stampResult] = Option.isSome(blobsOpt)
          ? yield* Effect.all(
              [
                loadBrandingImage(blobsOpt.value, input.workspaceId, "logo", input.branding.logo),
                loadBrandingImage(blobsOpt.value, input.workspaceId, "stamp", input.branding.stamp),
              ],
              { concurrency: 1 },
            )
          : ([
              { image: null, complete: true },
              { image: null, complete: true },
            ] as const);
        const bytes = yield* renderDocumentPdf(
          brandingPreviewToRenderModel(input, {
            logo: logoResult.image,
            stamp: stampResult.image,
          }),
          input.branding.pdfTemplate,
          input.language,
        ).pipe(Effect.provideService(PdfEngine, engine), Effect.orDie);
        return {
          filename: `preview-${input.kind}.pdf`,
          contentType: "application/pdf",
          bytes: Stream.succeed(bytes),
        };
      }),
    });
  }),
);

/** Builds all three PDF renderer ports over a supplied `PdfEngine` layer (useful in tests). */
export const makePdfRenderersLayer = <E, R>(
  engineLayer: Layer.Layer<PdfEngine, E, R>,
): Layer.Layer<DocumentRenderer | ReportPdfRenderer | BrandingPreview, E, R> =>
  Layer.mergeAll(DocumentRendererLive, ReportPdfRendererLive, BrandingPreviewLive).pipe(
    Layer.provide(engineLayer),
  );

/** Live PDF renderer ports over Chromium (`KVITBIT_CHROMIUM_PATH`). */
export const PdfRenderersLive: Layer.Layer<
  DocumentRenderer | ReportPdfRenderer | BrandingPreview,
  Config.ConfigError
> = makePdfRenderersLayer(PdfEngineLive);
