/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * Screen 04 — Tokenized Public Share Link (/i/:token).
 * Renders unpaid CZK/EUR documents with SPAYD/EPC QR block, bank details, copy helpers,
 * PDF download, paid/overdue/proforma/credit-note/cancelled/revoked states, and scoped
 * Workspace branding theme override when provided.
 */
import { Locale, SharedDocumentView, ShareToken, ThemeSource } from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, I18n, Theme } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Failure } from "../../app/api";
import { defineApiCommand } from "../../app/commands";
import { copy, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import { localeOptions } from "../../app/locales";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import * as Remote from "../../app/remote";
import { Mark } from "../../ui/brand";
import type { Markup } from "../../ui/html";

import { Icon } from "../../ui/icons";
import {
  Amount,
  Badge,
  Banner,
  Button,
  Card,
  Dl,
  Mono,
  Select,
  Separator,
  Table,
} from "../../ui/kit";
import { SkeletonSharePaper } from "../../ui/skeletons";
import { buttonVariants, cn, ui } from "../../ui/styles";
import { PaymentQrView } from "./_qr";
import {
  callApi,
  copyToClipboard,
  failureMessage,
  formatAddressLine,
  parseContact,
  parseIssuer,
  parseLine,
  settlementTone,
  statusTone,
} from "./_shared";

export const Route = RouteCases.Share;
export type Route = typeof Route.Type;

const ShareRemote = Remote.remoteSchema(SharedDocumentView);

export const Model = Schema.Struct({
  route: Route,
  token: Schema.String,
  doc: ShareRemote,
  pdfLanguage: Locale,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  GotDocument: { seq: Remote.Seq, token: Schema.String, doc: SharedDocumentView },
  FailedDocument: { seq: Remote.Seq, token: Schema.String, failure: Failure },
  ClickedRetry: {},
  SelectedPdfLanguage: { language: Locale },
  ClickedCopy: { value: Schema.String },
  CopiedValue: { ok: Schema.Boolean },
});
export type Message = typeof Message.Type;

const local = copy({
  cs: {
    issuer: "Dodavatel",
    buyer: "Odběratel",
    taxableSupply: "DUZP",
    linesCaption: "Položky dokladu",
    vatSummary: "Rekapitulace DPH",
    rate: "Sazba",
    base: "Základ",
    vatAmount: "DPH",
    gross: "Celkem",
    rounding: "Zaokrouhlení",
    vatCzk: "DPH v CZK",
    overdue: "Po splatnosti",
    updatedOn: "Aktualizováno {date}",
    account: "Číslo účtu",
  },
  en: {
    issuer: "Supplier",
    buyer: "Customer",
    taxableSupply: "Taxable supply",
    linesCaption: "Document line items",
    vatSummary: "VAT summary",
    rate: "Rate",
    base: "Base",
    vatAmount: "VAT",
    gross: "Total",
    rounding: "Rounding",
    vatCzk: "VAT in CZK",
    overdue: "Overdue",
    updatedOn: "Updated on {date}",
    account: "Account number",
  },
  pl: {
    issuer: "Sprzedawca",
    buyer: "Nabywca",
    taxableSupply: "Data sprzedaży",
    linesCaption: "Pozycje dokumentu",
    vatSummary: "Zestawienie VAT",
    rate: "Stawka",
    base: "Netto",
    vatAmount: "VAT",
    gross: "Razem",
    rounding: "Zaokrąglenie",
    vatCzk: "VAT w CZK",
    overdue: "Po terminie",
    updatedOn: "Zaktualizowano {date}",
    account: "Numer rachunku",
  },
  sk: {
    issuer: "Dodávateľ",
    buyer: "Odberateľ",
    taxableSupply: "Dátum dodania",
    linesCaption: "Položky dokladu",
    vatSummary: "Rekapitulácia DPH",
    rate: "Sadzba",
    base: "Základ",
    vatAmount: "DPH",
    gross: "Spolu",
    rounding: "Zaokrúhlenie",
    vatCzk: "DPH v CZK",
    overdue: "Po splatnosti",
    updatedOn: "Aktualizované {date}",
    account: "Číslo účtu",
  },
  uk: {
    issuer: "Постачальник",
    buyer: "Покупець",
    taxableSupply: "Дата постачання",
    linesCaption: "Позиції документа",
    vatSummary: "Підсумок ПДВ",
    rate: "Ставка",
    base: "База",
    vatAmount: "ПДВ",
    gross: "Разом",
    rounding: "Округлення",
    vatCzk: "ПДВ у CZK",
    overdue: "Прострочено",
    updatedOn: "Оновлено {date}",
    account: "Номер рахунку",
  },
  vi: {
    issuer: "Nhà cung cấp",
    buyer: "Khách hàng",
    taxableSupply: "Ngày chịu thuế",
    linesCaption: "Các mục của chứng từ",
    vatSummary: "Tổng hợp thuế GTGT",
    rate: "Thuế suất",
    base: "Giá tính thuế",
    vatAmount: "Thuế GTGT",
    gross: "Tổng cộng",
    rounding: "Làm tròn",
    vatCzk: "Thuế GTGT bằng CZK",
    overdue: "Quá hạn",
    updatedOn: "Cập nhật ngày {date}",
    account: "Số tài khoản",
  },
});

const FetchShare = defineApiCommand({
  message: Message,
  name: "PublicShareFetch",
  args: { token: Schema.String, seq: Remote.Seq },
  execute: ({ token, seq }) =>
    callApi(
      (client) => client.publicShare.open({ params: { token: ShareToken.make(token) } }),
      (doc) => Message.GotDocument({ seq, token, doc }),
      (failure) => Message.FailedDocument({ seq, token, failure }),
    ),
});

const CopyShare = defineApiCommand({
  message: Message,
  name: "PublicShareCopy",
  args: { value: Schema.String },
  execute: ({ value }) => copyToClipboard(value, (ok) => Message.CopiedValue({ ok })),
});

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  if (ctx.initialData?._tag === "Share" && ctx.initialData.token === route.token) {
    return {
      model: {
        route,
        token: route.token,
        doc: Remote.loaded(ctx.initialData.doc),
        pdfLanguage: ctx.initialData.doc.language,
      },
    };
  }
  const doc = Remote.load(Remote.idle);
  const seq = Remote.seqOf(doc);
  return {
    model: { route, token: route.token, doc, pdfLanguage: ctx.locale },
    commands: [FetchShare({ token: route.token, seq })],
  };
};

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const updateImpl = (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> =>
  Message.match(message, {
    GotDocument: ({ seq, token, doc }) => {
      if (token !== model.token) return { model };
      const next = Remote.succeed(model.doc, seq, doc);
      if (next === model.doc) return { model };
      return {
        model: {
          ...model,
          doc: next,
          pdfLanguage: next._tag === "Loaded" ? doc.language : model.pdfLanguage,
        },
      };
    },
    FailedDocument: ({ seq, token, failure }) =>
      token !== model.token
        ? { model }
        : { model: { ...model, doc: Remote.fail(model.doc, seq, failure) } },
    ClickedRetry: () => {
      const doc = Remote.load(model.doc);
      const seq = Remote.seqOf(doc);
      return {
        model: { ...model, doc },
        commands: [FetchShare({ token: model.token, seq })],
      };
    },
    SelectedPdfLanguage: ({ language }) => ({
      model: { ...model, pdfLanguage: language },
    }),
    ClickedCopy: ({ value }) => ({
      model,
      commands: [CopyShare({ value })],
    }),
    CopiedValue: ({ ok }) => ({
      model,
      outMessage: ok ? Intent_.toast(translator(ctx.locale).t("common.toast.copied")) : undefined,
    }),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (model: Model, ctx: PageContext): string => {
  const doc = Remote.dataOf(model.doc);
  const t = translator(ctx.locale);
  if (doc === undefined) return t.t("share.view.gone.title");
  const kind = t.translate(I18n.enumText({ name: "documentKind", value: doc.kind }));
  return t.t("share.view.title", { kind, number: doc.number });
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const shareThemeCache = new Map<string, string>();
const encodeTheme = Schema.encodeOption(Schema.fromJsonString(ThemeSource));

const SHARE_STYLE = "elegant" as const;

const scopedBrandCss = (doc: SharedDocumentView): string => {
  const theme = doc.branding.theme;
  const key = theme === null ? "default" : Option.getOrElse(encodeTheme(theme), () => "invalid");

  const hit = shareThemeCache.get(key);
  if (hit !== undefined) return hit;
  const resolved = doc.branding.theme === null ? null : Theme.resolveSource(doc.branding.theme);
  const schemes =
    resolved !== null && Result.isSuccess(resolved) ? resolved.success : Theme.KvitbitDefaultTheme;
  const css = Theme.themeStylesheet(schemes, SHARE_STYLE, ".kb-share-themed");
  if (shareThemeCache.size > 16) shareThemeCache.clear();
  shareThemeCache.set(key, css);
  return css;
};

const digitsOf = (value: string): string => Str.slice(0, 10)(Str.replace(/\D/g, "")(value));

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);

  const shareWrapClass = "mx-auto flex w-full max-w-[960px] flex-col gap-4 px-5 pt-6 pb-16";
  const sharePaperClass =
    "flex flex-col gap-6 rounded-panel border border-outline-variant bg-surface-container-lowest p-7";

  if (model.doc._tag === "Loading" || model.doc._tag === "Idle") {
    return (
      <div class={shareWrapClass} data-slot="share-wrap" aria-busy={String(true)}>
        <SkeletonSharePaper
          bankDetailsTitle={t.t("share.view.bankDetails")}
          issuerLabel={local(ctx.locale, "issuer")}
          buyerLabel={local(ctx.locale, "buyer")}
          lineHeaders={[
            t.t("common.field.description"),
            { label: t.t("common.field.quantity"), align: "end" },
            { label: t.t("common.field.unitPrice"), align: "end" },
            { label: t.t("common.field.vatRate"), align: "end" },
            { label: t.t("common.field.total"), align: "end" },
          ]}
        />
        <div class="flex items-center justify-center gap-2 pt-2 text-xs text-on-surface-variant">
          <Mark size={14} />
          <span>{t.t("share.view.poweredBy")}</span>
        </div>
      </div>
    );
  }

  if (model.doc._tag === "Failed") return unavailableShare(send, t, model.doc.failure);

  const doc = model.doc.data;
  const issuer = parseIssuer(doc.issuer);
  const contact = parseContact(doc.contact);
  const amountDueDisplay = Format.moneyDisplay(ctx.locale, doc.amountDue);
  const payable = awaitingPayment(doc);
  const isOverdue = payable && doc.dates.dueOn < ctx.today;
  const showPayBlock = payable && doc.kind !== "credit_note";
  const brandCss = scopedBrandCss(doc);

  return (
    <div
      class={cn("kb-share-themed", shareWrapClass)}
      data-slot="share-wrap"
      data-style={SHARE_STYLE}
      data-branded={doc.branding.theme !== null ? "1" : undefined}
    >
      <style id="kb-share-brand-theme">{brandCss}</style>
      {shareNotices(doc, t)}
      <article class={sharePaperClass}>
        {shareDocumentHeader(model, ctx, send, t, doc, issuer, isOverdue, amountDueDisplay)}
        {sharePaymentSection(ctx, send, t, doc, issuer, amountDueDisplay, showPayBlock)}
        {shareParties(ctx, issuer, contact)}
        {shareLineItems(ctx, t, doc, issuer)}
        {shareTotals(ctx, t, doc, issuer)}
        {shareNotes(doc)}
      </article>
      <div class="flex items-center justify-center gap-2 pt-2 text-xs text-on-surface-variant">
        <Mark size={14} />
        <span>{t.t("share.view.poweredBy")}</span>
      </div>
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);

const LOGO_FRAME =
  "flex h-14 w-24 flex-none items-center justify-center overflow-hidden rounded-control border border-outline-variant bg-surface";

/** Same-origin logo URL for this share token; revoked or expired tokens get 404 from the API. */
export const shareLogoUrl = (token: string): string =>
  `/api/v1/share/${encodeURIComponent(token)}/logo`;

const WHITESPACE = /\s+/;

const initialsOf = (name: string): string =>
  Arr.join(
    Arr.map(Arr.take(Arr.filter(Str.split(WHITESPACE)(Str.trim(name)), Str.isNonEmpty), 2), (w) =>
      Str.toUpperCase(Str.slice(0, 1)(w)),
    ),
    "",
  );

/** The issuer logo through publicShare.logo, or an initials monogram when branding has none. */
const shareIssuerLogo = (token: string, doc: SharedDocumentView, issuerName: string | undefined) =>
  doc.branding.logo !== null ? (
    <div class={LOGO_FRAME} data-slot="share-logo">
      {/* biome-ignore lint/performance/noImgElement: The logo streams from the share API, not a bundled asset. */}
      <img
        class="max-h-full max-w-full object-contain"
        src={shareLogoUrl(token)}
        alt={issuerName ?? ""}
      />
    </div>
  ) : (
    <div
      class={cn(LOGO_FRAME, "w-14 font-display text-lg text-on-surface-variant")}
      data-slot="share-logo-fallback"
      aria-hidden="true"
    >
      {issuerName === undefined ? <Mark size={20} /> : initialsOf(issuerName)}
    </div>
  );

const shareDocumentHeader = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  doc: SharedDocumentView,
  issuer: ReturnType<typeof parseIssuer>,
  isOverdue: boolean,
  amountDueDisplay: ReturnType<typeof Format.moneyDisplay>,
) => {
  const kindLabel = t.translate(I18n.enumText({ name: "documentKind", value: doc.kind }));
  const settlementLabel = t.translate(I18n.enumText({ name: "settlement", value: doc.settlement }));
  const statusLabel = t.translate(I18n.enumText({ name: "documentStatus", value: doc.status }));
  const pdfHref = `${doc.pdfUrl}${Str.includes("?")(doc.pdfUrl) ? "&" : "?"}language=${model.pdfLanguage}`;
  return (
    <header class="flex flex-wrap items-start justify-between gap-5 border-b border-outline-variant pb-4.5">
      <div class="flex items-start gap-4">
        {shareIssuerLogo(model.token, doc, issuer?.name)}
        <div class="flex flex-col gap-1.5">
          <div class={ui.row}>
            <h1>{t.t("share.view.title", { kind: kindLabel, number: doc.number })}</h1>
            <Badge label={settlementLabel} tone={settlementTone(doc.settlement)} />
            {doc.status !== "issued" && <Badge label={statusLabel} tone={statusTone(doc.status)} />}
            {isOverdue && <Badge label={local(ctx.locale, "overdue")} tone="overdue" />}
          </div>
          {issuer !== undefined && (
            <p class={ui.muted}>{t.t("share.view.from", { issuer: issuer.name })}</p>
          )}
          <div class={cn(ui.row, ui.small, ui.muted)}>
            <span>
              {t.t("share.view.issuedOn", {
                date: Format.formatDate({ locale: ctx.locale, date: doc.dates.issuedOn }),
              })}
            </span>
            {doc.dates.taxableSupplyOn !== null && (
              <span>
                {`${local(ctx.locale, "taxableSupply")}: ${Format.formatDate({ locale: ctx.locale, date: doc.dates.taxableSupplyOn })}`}
              </span>
            )}
            <span>
              {t.t("share.view.dueOn", {
                date: Format.formatDate({ locale: ctx.locale, date: doc.dates.dueOn }),
              })}
            </span>
          </div>
          {doc.updatedAt !== null && (
            <span class={ui.footnote}>
              {local(ctx.locale, "updatedOn", {
                date: Format.formatInstantDate({
                  locale: ctx.locale,
                  instant: doc.updatedAt,
                }),
              })}
            </span>
          )}
        </div>
      </div>
      <div class="flex flex-col items-start gap-1 @split:items-end">
        <span class={cn(ui.small, ui.muted)}>{t.t("share.view.amountDue")}</span>
        <span class={cn("font-display text-3xl leading-8.5", ui.num)}>{amountDueDisplay.text}</span>
        <div class={cn(ui.row, "mt-1.5")}>
          <Select
            id="share-pdf-language"
            label={t.t("share.view.language")}
            value={model.pdfLanguage}
            options={localeOptions}
            compact={true}
            onChange={(v) =>
              I18n.isLocale(v) ? send(Message.SelectedPdfLanguage({ language: v })) : undefined
            }
          />
          <a
            class={buttonVariants({ variant: "primary", size: "small" })}
            href={pdfHref}
            {...{ download: "" }}
          >
            <Icon name="download" size={16} />
            {t.t("common.action.downloadPdf")}
          </a>
        </div>
      </div>
    </header>
  );
};

const sharePaymentSection = (
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  doc: SharedDocumentView,
  issuer: ReturnType<typeof parseIssuer>,
  amountDueDisplay: ReturnType<typeof Format.moneyDisplay>,
  showPayBlock: boolean,
) => {
  if (!showPayBlock) return [];

  const accountNumber = issuer?.bankAccount?.accountNumber ?? "";
  const iban = issuer?.bankAccount?.iban ?? "";
  const bic = issuer?.bankAccount?.bic ?? "";
  const vs = digitsOf(doc.number);
  return [
    <section
      class="grid grid-cols-[minmax(0,1fr)] items-center gap-6 rounded-panel border border-outline-variant bg-surface-container-low p-4.5 @split:grid-cols-[auto_minmax(0,1fr)]"
      aria-label={t.t("share.view.bankDetails")}
    >
      {doc.paymentQr !== null && (
        <div class="flex flex-col items-center gap-1.5">
          <PaymentQrView
            payload={doc.paymentQr.payload}
            ariaLabel={t.translate(
              I18n.enumText({ name: "qrFormat", value: doc.paymentQr.format }),
            )}
          />
          <span class={ui.small}>
            {t.translate(I18n.enumText({ name: "qrFormat", value: doc.paymentQr.format }))}
          </span>
          <span class={ui.footnote}>{t.t("share.view.scanHint")}</span>
        </div>
      )}
      <div class={ui.stack}>
        <h2>{t.t("share.view.bankDetails")}</h2>
        <Dl
          rows={[
            ...(accountNumber !== ""
              ? [[local(ctx.locale, "account"), <Mono value={accountNumber} />] as const]
              : []),
            ...(iban !== ""
              ? [[t.t("common.field.iban"), <Mono value={Format.formatIban(iban)} />] as const]
              : []),
            ...(bic !== "" ? [[t.t("common.field.bic"), <Mono value={bic} />] as const] : []),
            ...(vs !== ""
              ? [[t.t("common.field.variableSymbol"), <Mono value={vs} />] as const]
              : []),
            [t.t("share.view.amountDue"), <Amount value={amountDueDisplay.text} />],
          ]}
        />
        <div class={ui.row}>
          {iban !== "" && (
            <Button
              label={t.t("share.view.copyIban")}
              onClick={send(
                Message.ClickedCopy({
                  value: iban,
                }),
              )}
              small={true}
            />
          )}
          {vs !== "" && (
            <Button
              label={t.t("share.view.copyVs")}
              onClick={send(Message.ClickedCopy({ value: vs }))}
              small={true}
            />
          )}
          <Button
            label={t.t("share.view.copyAmount")}
            onClick={send(
              Message.ClickedCopy({
                value: String(doc.amountDue.amount),
              }),
            )}
            small={true}
          />
        </div>
      </div>
    </section>,
  ];
};

const shareParties = (
  ctx: PageContext,
  issuer: ReturnType<typeof parseIssuer>,
  contact: ReturnType<typeof parseContact>,
) => (
  <section class="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-5">
    <div class="flex flex-col gap-1">
      <span class={cn(ui.small, ui.muted)}>{local(ctx.locale, "issuer")}</span>
      <strong>{issuer?.name ?? ""}</strong>
      {issuer?.address !== undefined && (
        <span class={ui.small}>{formatAddressLine(issuer.address)}</span>
      )}
      {issuer?.ico !== undefined && issuer?.ico !== null && issuer?.ico !== "" && (
        <span class={cn(ui.small, ui.muted)}>{`IČO: ${issuer.ico}`}</span>
      )}
      {issuer?.dic !== undefined && issuer?.dic !== null && issuer?.dic !== "" && (
        <span class={cn(ui.small, ui.muted)}>{`DIČ: ${issuer.dic}`}</span>
      )}
      {issuer?.registerEntry !== undefined &&
        issuer?.registerEntry !== null &&
        issuer?.registerEntry !== "" && <span class={ui.footnote}>{issuer.registerEntry}</span>}
    </div>
    <div class="flex flex-col gap-1">
      <span class={cn(ui.small, ui.muted)}>{local(ctx.locale, "buyer")}</span>
      <strong>{contact?.name ?? ""}</strong>
      {contact?.address !== undefined && (
        <span class={ui.small}>{formatAddressLine(contact.address)}</span>
      )}
      {contact?.ico !== undefined && contact?.ico !== null && contact?.ico !== "" && (
        <span class={cn(ui.small, ui.muted)}>{`IČO: ${contact.ico}`}</span>
      )}
      {contact?.dic !== undefined && contact?.dic !== null && contact?.dic !== "" && (
        <span class={cn(ui.small, ui.muted)}>{`DIČ: ${contact.dic}`}</span>
      )}
    </div>
  </section>
);

const shareHasVat = (
  doc: SharedDocumentView,
  issuer: ReturnType<typeof parseIssuer>,
  lines: ReadonlyArray<{ readonly parsed: ReturnType<typeof parseLine> }>,
): boolean =>
  doc.taxDocument ||
  issuer?.regime === "vat_payer" ||
  Arr.some(
    lines,
    (r) => r.parsed?.treatment !== undefined && r.parsed.treatment !== "outside_scope",
  );

const shareLineTotalHeader = (
  t: ReturnType<typeof translator>,
  doc: SharedDocumentView,
  showVat: boolean,
): string => {
  if (!showVat) return t.t("documents.editor.line.total");
  const inclVat = doc.pricesIncludeVat ?? doc.kind === "payment_tax_document";
  return t.t(inclVat ? "documents.editor.line.totalInclVat" : "documents.editor.line.totalExclVat");
};

const shareLineItems = (
  ctx: PageContext,
  t: ReturnType<typeof translator>,
  doc: SharedDocumentView,
  issuer: ReturnType<typeof parseIssuer>,
) => {
  const lines = Arr.map(doc.lines, (raw, i) => ({ raw, parsed: parseLine(raw), key: `l-${i}` }));
  const showVat = shareHasVat(doc, issuer, lines);
  return (
    <Table<(typeof lines)[number]>
      caption={local(ctx.locale, "linesCaption")}
      rowKey={(row) => row.key}
      rows={lines}
      columns={[
        {
          header: t.t("common.field.description"),
          cell: (r) => r.parsed?.description ?? "",
        },
        ...(Arr.some(
          lines,
          (r) =>
            r.parsed !== undefined &&
            (r.parsed.quantity !== null ||
              (r.parsed.unit !== undefined && r.parsed.unit !== null && r.parsed.unit !== "")),
        )
          ? [
              {
                header: t.t("common.field.quantity"),
                align: "end" as const,
                numeric: true,
                cell: (r: (typeof lines)[number]): string => {
                  if (r.parsed === undefined) return "";
                  if (r.parsed.quantity !== null) {
                    return Format.formatQuantity({
                      locale: ctx.locale,
                      value: r.parsed.quantity,
                      unit: r.parsed.unit ?? undefined,
                    });
                  }
                  return r.parsed.unit ?? "";
                },
              },
              {
                header: t.t("common.field.unitPrice"),
                align: "end" as const,
                numeric: true,
                cell: (r: (typeof lines)[number]): string =>
                  r.parsed === undefined ||
                  (r.parsed.quantity === null &&
                    (r.parsed.unit === undefined || r.parsed.unit === null || r.parsed.unit === ""))
                    ? ""
                    : Format.moneyDisplay(ctx.locale, {
                        amount: r.parsed.unitPrice,
                        currency: doc.totals.gross.currency,
                      }).text,
              },
            ]
          : []),
        ...(doc.taxDocument
          ? [
              {
                header: t.t("common.field.vatRate"),
                align: "end" as const,
                numeric: true,
                cell: (r: (typeof lines)[number]) =>
                  r.parsed?.ratePercent !== undefined
                    ? Format.formatVatRate(ctx.locale, Number(r.parsed.ratePercent))
                    : "—",
              },
            ]
          : []),
        {
          header: shareLineTotalHeader(t, doc, showVat),
          align: "end",
          numeric: true,
          cell: (r) =>
            r.parsed !== undefined
              ? Format.moneyDisplay(ctx.locale, {
                  amount: r.parsed.amount,
                  currency: doc.totals.gross.currency,
                }).text
              : "",
        },
      ]}
    />
  );
};

const shareTotals = (
  ctx: PageContext,
  t: ReturnType<typeof translator>,
  doc: SharedDocumentView,
  issuer: ReturnType<typeof parseIssuer>,
) => {
  const netDisplay = Format.moneyDisplay(ctx.locale, doc.totals.net);
  const vatDisplay = Format.moneyDisplay(ctx.locale, doc.totals.vat);
  const grossDisplay = Format.moneyDisplay(ctx.locale, doc.totals.gross);
  const showVat =
    doc.taxDocument ||
    issuer?.regime === "vat_payer" ||
    Arr.some(doc.totals.buckets, (b) => b.treatment !== "outside_scope");
  return (
    <div class="flex min-w-[min(320px,100%)] flex-col gap-1.5 self-end">
      <div class="flex justify-between gap-6 text-sm">
        <span class={ui.muted}>
          {showVat ? t.t("documents.editor.totals.subtotalExclVat") : t.t("common.field.subtotal")}
        </span>
        <Amount value={netDisplay.text} />
      </div>
      {doc.taxDocument && (
        <div class="flex justify-between gap-6 text-sm">
          <span class={ui.muted}>{t.t("common.field.vat")}</span>
          <Amount value={vatDisplay.text} />
        </div>
      )}
      {doc.totals.vatCzk !== null && (
        <div class={cn("flex justify-between gap-6", ui.small)}>
          <span class={ui.muted}>{local(ctx.locale, "vatCzk")}</span>
          <Amount
            value={
              Format.moneyDisplay(ctx.locale, {
                amount: doc.totals.vatCzk.amount,
                currency: doc.totals.vatCzk.currency,
              }).text
            }
          />
        </div>
      )}
      <div class="flex justify-between gap-6 border-t border-outline-variant pt-2 font-display text-lg">
        <span>
          {t.t(
            doc.settlement === "unpaid" && awaitingPayment(doc)
              ? "documents.editor.totals.totalDue"
              : "common.field.total",
          )}
        </span>
        <Amount value={grossDisplay.text} />
      </div>
    </div>
  );
};

const shareNotes = (doc: SharedDocumentView) =>
  doc.note !== null || doc.statutoryNotes.length > 0 || doc.branding.footerText !== null
    ? [
        <Separator />,
        <div class="flex flex-col gap-1.5">
          {doc.note !== null && <p class={ui.small}>{doc.note}</p>}
          {Arr.map(doc.statutoryNotes, (n) => (
            <p class={ui.footnote}>{n.text}</p>
          ))}
          {doc.branding.footerText !== null && <p class={ui.footnote}>{doc.branding.footerText}</p>}
        </div>,
      ]
    : [];

const shareNotices = (doc: SharedDocumentView, t: ReturnType<typeof translator>) => [
  ...(doc.viewerIsIssuer ? [<Banner text={t.t("share.view.issuerPreview")} tone="info" />] : []),
  ...(doc.status === "cancelled"
    ? [<Banner text={t.t("share.view.cancelled")} tone="error" />]
    : []),
  ...(doc.settlement === "paid"
    ? [<Banner text={t.t("share.view.paidThanks")} tone="info" />]
    : []),
  ...(doc.kind === "proforma"
    ? [<Banner text={t.t("share.view.notTaxDocument")} tone="neutral" />]
    : []),
  ...(doc.kind === "credit_note" && doc.correctsNumber !== null
    ? [
        <Banner
          text={t.t("share.view.creditNoteFor", { number: doc.correctsNumber })}
          tone="neutral"
        />,
      ]
    : []),
];

const unavailableShare = (
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  failure: Failure,
) => {
  const gone = failure.tag === "NotFound" || failure.tag === "Forbidden";
  return (
    <div class="grid flex-1 place-items-center px-4 pt-10 pb-16">
      <Card padding="spacious" class="flex w-[min(520px,100%)] flex-col gap-3.5">
        <div class={ui.row}>
          <Icon name="alert" size={20} />
          <h1>{gone ? t.t("share.view.gone.title") : t.t("common.state.error")}</h1>
        </div>
        <p class={ui.muted}>{gone ? t.t("share.view.gone.body") : failureMessage(t, failure)}</p>
        {!gone && (
          <div class={ui.row}>
            <Button
              label={t.t("common.action.retry")}
              onClick={send(Message.ClickedRetry())}
              variant="primary"
            />
          </div>
        )}
      </Card>
    </div>
  );
};

const awaitingPayment = (doc: SharedDocumentView): boolean =>
  doc.status === "issued" && (doc.settlement === "unpaid" || doc.settlement === "partially_paid");
