/**
 * Turns a `DocumentRenderModel` into display strings and visibility flags shared by both
 * templates. Every string here is plain text: templates escape at interpolation.
 */

import {
  CurrencyCode,
  type Locale,
  localizeRegisterEntry,
  type VatBucket,
  type VatTreatment,
} from "@kvitbit/domain";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Base64 from "effect/encoding/Base64";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { toSvg } from "../qr/svg";
import {
  currencyUnit,
  escapeHtml,
  formatDate,
  formatMoney,
  formatPercent,
  formatQuantity,
  formatRate,
  groupIban,
} from "./format";
import { LABELS, type Labels } from "./labels";
import { HORIZONTAL_LOCKUP_LIGHT_SVG } from "./lockup";
import type {
  DocumentRenderModel,
  RenderBranding,
  RenderImage,
  RenderLine,
  RenderParty,
  RenderReference,
} from "./model";
import { type PrintedNote, statutoryNotes, statutoryTitle } from "./statutory";

interface LineRow {
  readonly description: string;
  readonly quantity: string;
  readonly unitPrice: string;
  readonly vat: string;
  readonly total: string;
  readonly deduction: boolean;
  readonly negative: boolean;
}

export interface Prepared {
  readonly lang: Locale;
  readonly t: Labels;
  readonly title: string;
  readonly number: string;
  readonly draft: boolean;
  readonly final: boolean;
  readonly showVat: boolean;
  readonly showQuantityColumns: boolean;
  readonly showRecap: boolean;
  readonly lineTotalHeader: string;
  readonly lines: ReadonlyArray<LineRow>;
  readonly recap: ReadonlyArray<{
    readonly label: string;
    readonly base: string;
    readonly vat: string;
    readonly gross: string;
  }>;
  readonly recapTotal: null | {
    readonly base: string;
    readonly vat: string;
    readonly gross: string;
  };
  readonly subtotals: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly tone?: "deduction";
  }>;
  /** Modern Minimal splits VAT per rate. */
  readonly vatPerRate: ReadonlyArray<{ readonly label: string; readonly value: string }>;
  readonly grandLabel: string;
  readonly grandLabelShort: string;
  readonly grand: string;
  readonly czkEquivalent: string | null;
  readonly notes: ReadonlyArray<PrintedNote>;
  readonly registerEntry: string | null;
  readonly fxNote: string | null;
  readonly referenceText: string | null;
  readonly meta: {
    readonly issuedOn: string;
    readonly taxPoint: string | null;
    readonly dueOn: string | null;
    readonly paymentMethod: string;
    readonly accountNumber: string | null;
    readonly iban: string | null;
    readonly bic: string | null;
    readonly variableSymbol: string | null;
    readonly orderNumber: string | null;
  };
  readonly issuerIds: string;
  readonly customerIds: string;
  /** Trusted markup (generated SVG), never user text. */
  readonly qrSvg: string | null;
  readonly qrCaption: string;
  readonly accent: string;
  readonly tint: string;
  readonly logo: string | null;
  readonly stamp: string | null;
  readonly initials: string;
  readonly footer: string | null;
  readonly brandMark: string;
}

export const prepare: {
  (lang: Locale): (model: DocumentRenderModel) => Prepared;
  (model: DocumentRenderModel, lang: Locale): Prepared;
} = Fn.dual(2, (model: DocumentRenderModel, lang: Locale): Prepared => {
  const t = LABELS[lang];
  const money = formatMoney(model.currency, lang);
  const deductions = Arr.filter(model.lines, (line) => line.role === "deduction");
  const final =
    model.kind === "invoice" && (model.reference?.kind === "settlement" || deductions.length > 0);
  const treatments = new Set(Arr.map(model.lines, (line) => line.treatment));
  const showVat =
    model.regime === "vat_payer" ||
    Arr.some([...treatments], (treatment) => treatment !== "outside_scope");
  const pricesIncludeVat = model.pricesIncludeVat ?? model.kind === "payment_tax_document";
  const showQuantityColumns = Arr.some(
    model.lines,
    (line) => line.quantity !== null || (line.unit !== null && line.unit !== ""),
  );

  return {
    lang,
    t,
    ...documentDisplay(model, lang, t, final, showVat),
    final,
    showVat,
    showQuantityColumns,
    lineTotalHeader: lineTotalHeaderOf(showVat, pricesIncludeVat, t),
    lines: Arr.map(model.lines, (line) => lineRow(line, lang, t, money)),
    ...vatRecap(model.totals, lang, t, money),
    subtotals: subtotalRows(
      model.totals,
      final ? deductions : [],
      showVat,
      pricesIncludeVat,
      t,
      money,
    ),
    ...grandLabels(model.kind, final, t),
    grand: money(model.totals.gross.amount),
    ...fxDisclosure(model, lang, t, showVat),
    ...notesForPrinting(model, treatments, lang),
    referenceText: referenceText(model.reference, lang, t),
    meta: documentMetadata(model, lang, t),
    issuerIds: partyIds(model.issuer, t),
    customerIds: partyIds(model.customer, t),
    ...paymentQr(model.paymentQr, t),
    ...documentBranding(model),
  };
});

const DEFAULT_ACCENT = "#18181B";
const ACCENT_COLOR = /^#[0-9a-fA-F]{6}$/;
const WORD_SEPARATOR = /\s+/;
const LEADING_LETTER = /^\p{L}/u;
const CZK = CurrencyCode.make("CZK");

/** Accent as `#RRGGBB`; anything else falls back so branding can never inject CSS. */
const safeAccent = (color: string): string =>
  ACCENT_COLOR.test(color) ? Str.toUpperCase(color) : DEFAULT_ACCENT;

/** The accent mixed 7 % into white, matching the mockups' tint swatches. */
const tintOf = (accent: string): string => {
  const n = Number.parseInt(Str.slice(1)(accent), 16);
  const mix = (c: number) => Str.padStart(2, "0")(Math.round(255 - (255 - c) * 0.07).toString(16));
  return Str.toUpperCase(`#${mix((n >> 16) & 255)}${mix((n >> 8) & 255)}${mix(n & 255)}`);
};

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]);

/** A data-URI `<img>`; other media types are dropped. */
const imageTag = (image: RenderImage | null, cls: string, alt: string): string | null => {
  if (image === null || !IMAGE_TYPES.has(image.mediaType)) return null;
  const b64 = Base64.encode(image.bytes);
  return `<img class="${cls}" alt="${escapeHtml(alt)}" src="data:${image.mediaType};base64,${b64}">`;
};

const initialsOf = (name: string): string => {
  const words = Arr.filter(
    Str.split(name, WORD_SEPARATOR),
    (w) => LEADING_LETTER.test(w) && !Str.includes(".")(w),
  ).slice(0, 2);
  const letters = Arr.join(
    Arr.map(words, (w) => Str.toUpperCase(Array.from(w)[0] ?? "")),
    "",
  );
  return letters === "" ? Str.toUpperCase(Array.from(Str.trim(name))[0] ?? "") : letters;
};

export interface BrandingView {
  readonly accent: string;
  readonly tint: string;
  readonly logo: string | null;
  readonly initials: string;
  readonly brandMark: string;
}

export const brandingView: {
  (issuerName: string): (branding: RenderBranding) => BrandingView;
  (branding: RenderBranding, issuerName: string): BrandingView;
} = Fn.dual(2, (branding: RenderBranding, issuerName: string): BrandingView => {
  const accent = safeAccent(branding.accentColor);
  return {
    accent,
    tint: tintOf(accent),
    logo: imageTag(branding.logo, "logo-img", issuerName),
    initials: initialsOf(issuerName),
    // The title id is made unique so the artwork never collides with page ids.
    brandMark: Fn.pipe(
      HORIZONTAL_LOCKUP_LIGHT_SVG,
      Str.replace(/\s*\n\s*/g, ""),
      Str.replaceAll('"title"', '"kvitbit-lockup-title"'),
    ),
  };
});

const isRated = (treatment: VatTreatment): treatment is "standard" | "reduced" =>
  treatment === "standard" || treatment === "reduced";

const treatmentShort = (line: RenderLine, lang: Locale, t: Labels): string =>
  isRated(line.treatment) ? formatPercent(line.ratePercent, lang) : t.treatments[line.treatment];

const sumOf = (xs: ReadonlyArray<BigDecimal.BigDecimal>): BigDecimal.BigDecimal =>
  Arr.reduce(xs, BigDecimal.fromBigInt(0n), BigDecimal.sum);

type MoneyFormatter = (amount: BigDecimal.BigDecimal) => string;

const formatLineQuantity = (line: RenderLine, lang: Locale, hasUnit: boolean): string => {
  if (line.quantity === null) {
    return hasUnit ? (line.unit ?? "") : "";
  }
  const unitSuffix = hasUnit ? ` ${line.unit}` : "";
  return formatQuantity(line.quantity, lang) + unitSuffix;
};

const lineRow = (line: RenderLine, lang: Locale, t: Labels, money: MoneyFormatter): LineRow => {
  const hasUnit = line.unit !== null && line.unit !== "";
  const isLumpSum = line.quantity === null && !hasUnit;
  const quantity = formatLineQuantity(line, lang, hasUnit);
  return {
    description: line.description,
    quantity,
    unitPrice: isLumpSum ? "" : money(line.unitPrice),
    vat: treatmentShort(line, lang, t),
    total: money(line.total),
    deduction: line.role === "deduction",
    negative: line.role === "item" && BigDecimal.isNegative(line.total),
  };
};

const bucketLabel = (bucket: VatBucket, lang: Locale, t: Labels): string =>
  isRated(bucket.treatment)
    ? formatPercent(bucket.ratePercent, lang)
    : t.treatmentsLong[bucket.treatment];

const vatRecap = (
  totals: DocumentRenderModel["totals"],
  lang: Locale,
  t: Labels,
  money: MoneyFormatter,
): Pick<Prepared, "recap" | "recapTotal" | "vatPerRate"> => {
  const recap = Arr.map(totals.buckets, (bucket) => ({
    label: bucketLabel(bucket, lang, t),
    base: money(bucket.base),
    vat: money(bucket.vat),
    gross: money(bucket.gross),
  }));
  const recapTotal =
    recap.length > 1
      ? {
          base: money(totals.net.amount),
          vat: money(totals.vat.amount),
          gross: money(sumOf(Arr.map(totals.buckets, (bucket) => bucket.gross))),
        }
      : null;
  const vatPerRate = Arr.map(
    Arr.filter(totals.buckets, (bucket) => isRated(bucket.treatment)),
    (bucket) => ({
      label: `${t.vatAt} ${formatPercent(bucket.ratePercent, lang)}`,
      value: money(bucket.vat),
    }),
  );
  return { recap, recapTotal, vatPerRate };
};

const HUNDRED = BigDecimal.fromBigInt(100n);

const lineTotalHeaderOf = (showVat: boolean, pricesIncludeVat: boolean, t: Labels): string => {
  if (!showVat) return t.total;
  return pricesIncludeVat ? t.totalInclVat : t.totalExclVat;
};

const deductedLineGross = (line: RenderLine, pricesIncludeVat: boolean): BigDecimal.BigDecimal => {
  if (line.grossTotal !== undefined) return line.grossTotal;
  if (pricesIncludeVat || BigDecimal.isZero(line.ratePercent)) return line.total;
  const vat = BigDecimal.round(
    line.total.pipe(BigDecimal.multiply(line.ratePercent), BigDecimal.divideUnsafe(HUNDRED)),
    { scale: 2, mode: "half-from-zero" },
  );
  return BigDecimal.sum(line.total, vat);
};

const subtotalRows = (
  totals: DocumentRenderModel["totals"],
  deductedLines: ReadonlyArray<RenderLine>,
  showVat: boolean,
  pricesIncludeVat: boolean,
  t: Labels,
  money: MoneyFormatter,
): Prepared["subtotals"] => {
  const rows: Array<Prepared["subtotals"][number]> = [];
  const rounding = totals.roundingAdjustment.amount;
  if (deductedLines.length > 0) {
    const deducted = sumOf(
      Arr.map(deductedLines, (line) => deductedLineGross(line, pricesIncludeVat)),
    );
    // Gross already includes payment rounding, which prints as its own row below.
    const supplies = totals.gross.amount.pipe(
      BigDecimal.subtract(rounding),
      BigDecimal.subtract(deducted),
    );
    rows.push({ label: t.suppliesTotal, value: money(supplies) });
    rows.push({ label: t.lessDeposit, value: money(deducted), tone: "deduction" });
  } else if (showVat) {
    rows.push({ label: t.subtotal, value: money(totals.net.amount) });
    rows.push({ label: t.vatTotal, value: money(totals.vat.amount) });
  }
  if (!BigDecimal.isZero(rounding)) {
    rows.push({ label: t.rounding, value: money(rounding) });
  }
  return rows;
};

const grandLabels = (
  kind: DocumentRenderModel["kind"],
  final: boolean,
  t: Labels,
): Pick<Prepared, "grandLabel" | "grandLabelShort"> => {
  if (kind === "payment_tax_document")
    return { grandLabel: t.grandPaid, grandLabelShort: t.grandPaid };
  if (kind === "credit_note")
    return { grandLabel: t.grandCredit, grandLabelShort: t.grandCreditShort };
  if (final) return { grandLabel: t.grandRemaining, grandLabelShort: t.grandRemainingShort };
  return { grandLabel: t.grandDue, grandLabelShort: t.grandDue };
};

const vatInCzk = (totals: DocumentRenderModel["totals"], lang: Locale, t: Labels): string => {
  const czk = formatMoney(CZK, lang);
  const parts = Arr.flatMap(totals.buckets, (bucket) =>
    bucket.vatCzk === null ? [] : [`${bucketLabel(bucket, lang, t)}: ${czk(bucket.vatCzk)}`],
  );
  if (totals.vatCzk !== null && parts.length !== 1) {
    const total = czk(totals.vatCzk.amount);
    parts.push(parts.length === 0 ? total : `${t.vatSum} ${total}`);
  }
  return parts.length === 0 ? "" : ` ${t.vatInCzk}: ${Arr.join(parts, "; ")}.`;
};

const fxDisclosure = (
  model: DocumentRenderModel,
  lang: Locale,
  t: Labels,
  showVat: boolean,
): Pick<Prepared, "czkEquivalent" | "fxNote"> => {
  const { currency, fx, totals } = model;
  if (currency === "CZK" || fx === null) return { czkEquivalent: null, fxNote: null };

  const perUnit = BigDecimal.divideUnsafe(fx.rate, BigDecimal.fromBigInt(BigInt(fx.quantity)));
  const source = fx.source === "cnb" ? t.cnb : t.manualRate;
  const converted = totals.gross.amount.pipe(BigDecimal.multiply(perUnit), formatMoney(CZK, lang));
  const pair = `${fx.quantity} ${currency} = ${formatRate(fx.rate, lang)} ${currencyUnit(CZK, lang)}`;
  const fixingDate =
    fx.source === "cnb" && fx.fixingDate !== null ? formatDate(fx.fixingDate, lang) : null;
  // VAT-specific wording and CZK VAT only on VAT tax documents.
  const fxNote =
    showVat && model.taxDocument
      ? t.fxDisclosure(fixingDate, pair) + vatInCzk(totals, lang, t)
      : t.fxRate(fixingDate, pair);
  return { czkEquivalent: `≈ ${converted} (${source})`, fxNote };
};

const isRegisterEntryNote = (note: { readonly code: string }): boolean =>
  note.code === "register_entry" || note.code === "commercial_register";

const notesForPrinting = (
  model: DocumentRenderModel,
  treatments: ReadonlySet<VatTreatment>,
  lang: Locale,
): Pick<Prepared, "notes" | "registerEntry"> => {
  const allNotes =
    model.statutoryNotes ??
    statutoryNotes({
      kind: model.kind,
      regime: model.regime,
      treatments,
      issuerRegisterEntry: model.issuer.registerEntry,
      language: lang,
    });
  const entry = Arr.findFirst(allNotes, isRegisterEntryNote);
  return {
    notes: Arr.filter(allNotes, (note) => !isRegisterEntryNote(note)),
    registerEntry: localizeRegisterEntry(
      Option.getOrUndefined(entry)?.text ?? model.issuer.registerEntry,
      lang,
    ),
  };
};

const referenceText = (ref: RenderReference | null, lang: Locale, t: Labels): string | null => {
  switch (ref?.kind) {
    case undefined:
      return null;
    case "payment":
      return t.refPayment(formatDate(ref.receivedOn, lang), ref.proformaNumber);
    case "correction":
      return t.refCorrection(
        ref.originalNumber,
        formatDate(ref.originalIssuedOn, lang),
        ref.reason,
      );
    case "settlement":
      return t.refSettlement(
        Arr.join(ref.proformaNumbers, ", "),
        Arr.join(ref.paymentTaxDocumentNumbers, ", "),
      );
  }
};

const documentMetadata = (
  model: DocumentRenderModel,
  lang: Locale,
  t: Labels,
): Prepared["meta"] => {
  const { dates, bankAccount } = model;
  const date = formatDate(lang);
  return {
    issuedOn: date(dates.issuedOn),
    taxPoint:
      model.taxDocument && dates.taxableSupplyOn !== null ? date(dates.taxableSupplyOn) : null,
    dueOn: model.kind === "payment_tax_document" || dates.dueOn === null ? null : date(dates.dueOn),
    paymentMethod: t.paymentMethods[model.paymentMethod],
    accountNumber: bankAccount?.accountNumber ?? null,
    iban: bankAccount !== null && bankAccount.iban !== null ? groupIban(bankAccount.iban) : null,
    bic:
      bankAccount !== null && bankAccount.bic !== null && bankAccount.bic !== ""
        ? bankAccount.bic
        : null,
    variableSymbol: model.variableSymbol,
    orderNumber: model.orderNumber,
  };
};

const partyIds = (party: RenderParty, t: Labels): string => {
  const { companyId, vatId } = party;
  return Arr.join(
    Arr.filter(
      [
        companyId !== null && companyId !== "" ? `${t.companyId}: ${companyId}` : null,
        vatId !== null && vatId !== "" ? `${t.vatId}: ${vatId}` : null,
      ],
      (entry) => entry !== null,
    ),
    " · ",
  );
};

const paymentQr = (
  qr: DocumentRenderModel["paymentQr"],
  t: Labels,
): Pick<Prepared, "qrSvg" | "qrCaption"> => ({
  qrSvg: qr === null ? null : toSvg(qr.payload, { margin: 4, color: "#09090B" }),
  qrCaption: qr?.format === "epc" ? t.qrEpc : t.qrSpayd,
});

const documentBranding = (
  model: DocumentRenderModel,
): BrandingView & Pick<Prepared, "stamp" | "footer"> => ({
  ...brandingView(model.branding, model.issuer.name),
  stamp: imageTag(model.branding.stamp, "stamp-img", model.issuer.name),
  footer: model.branding.footerText,
});

const documentDisplay = (
  model: DocumentRenderModel,
  lang: Locale,
  t: Labels,
  final: boolean,
  showVat: boolean,
): Pick<Prepared, "title" | "number" | "draft" | "showRecap"> => ({
  title: statutoryTitle({
    kind: model.kind,
    taxDocument: model.taxDocument,
    final,
    language: lang,
  }),
  number: model.number ?? t.draftNumber,
  draft: model.status === "draft",
  showRecap: showVat && model.taxDocument && model.totals.buckets.length > 0,
});
