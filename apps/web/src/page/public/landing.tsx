/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * Screen 01 — Public Marketing Landing (Persuade).
 * K4 lockup, T4 subtle pattern hero, localized feature cards, miniature invoice preview,
 * and CTAs to sign-up, sign-in, Android download, and `/app/` PWA.
 */
import { ConfigView, DEVELOPER_DOCS } from "@kvitbit/api-contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { Failure, getPublicConfig } from "../../app/api";
import { defineApiCommand } from "../../app/commands";
import { copy, translator } from "../../app/i18n";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import { Lockup } from "../../ui/brand";
import type { Markup } from "../../ui/html";
import { Icon, type IconName } from "../../ui/icons";
import { Badge, Banner, Card, LinkButton, Separator } from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import { callApi, GITHUB_ORG_URL } from "./_shared";

export const Route = RouteCases.Landing;
export type Route = typeof Route.Type;

const ConfigRemote = Remote.remoteSchema(ConfigView);

export const Model = Schema.Struct({
  route: Route,
  config: ConfigRemote,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  GotConfig: { seq: Remote.Seq, config: ConfigView },
  FailedConfig: { seq: Remote.Seq, failure: Failure },
});
export type Message = typeof Message.Type;

const local = copy({
  cs: {
    workflow: "Od první faktury k úhradě",
    draft:
      "Fakturujete práci za poslední měsíc? Vyberte odběratele z kontaktů nebo ho vyhledejte podle IČO. Do konceptu zadejte počet hodin a hodinovou sazbu. Často používané služby si uložte do ceníku, abyste příště nemuseli opisovat názvy ani ceny.",
    send: "Před vystavením zkontrolujte částku, měnu, účet a datum splatnosti. Zvolte jazyk dokladu pro odběratele. Fakturu pak můžete poslat e-mailem nebo sdílet odkaz. Zákazník si přes něj bez přihlášení stáhne PDF a načte platební údaje pomocí QR kódu v bankovní aplikaci.",
    paid: "Jakmile peníze dorazí na účet, zapište k faktuře datum a částku platby. Pokud zákazník platí po částech, evidujte každou úhradu zvlášť. U faktury uvidíte, kolik ještě zbývá doplatit. Pro pravidelnou měsíční fakturaci si můžete připravit šablonu nebo nastavit opakování.",
    androidCta: "Aplikace pro Android",
    pwaCta: "Otevřít mobilní web (/app/)",
    featuresHeading: "Vše, co potřebujete pro bezchybnou fakturaci",
    previewLabel: "Ukázka dokladu",
    previewNumber: "Faktura 2026-0042",
    previewIssuer: "Novák Design s.r.o. · IČO 01234567",
    previewBuyer: "Ateliér Stromovka a.s.",
    previewDue: "Splatnost 14 dní · QR Platba",
    previewStatus: "Zaplaceno",
    selfHostAction: "Stáhnout Android aplikaci",
    developersCta: "Pro vývojáře: API a MCP",
    githubCta: "Kvitbit na GitHubu",
  },
  en: {
    workflow: "From your first invoice to payment",
    draft:
      "Billing a client for last month’s work? Pick the client from your contacts or look up the company by its Czech registration number (IČO). Enter your hours and hourly rate in a draft. Save services you use often to your price list so you can reuse their names and prices next time.",
    send: "Check the total, currency, bank account and due date before you issue the invoice. Choose the language your client reads. Send the invoice by email or share a link. Your client can open it without signing in, download a PDF and scan the QR code in a banking app to fill in the payment details.",
    paid: "When the money reaches your account, record the date and amount on the invoice. If your client pays in instalments, record each payment separately to see how much is still due. For work you bill every month, you can save a template or set up a recurring invoice.",
    androidCta: "Android app",
    pwaCta: "Open mobile web (/app/)",
    featuresHeading: "Everything you need for compliant invoicing",
    previewLabel: "Document preview",
    previewNumber: "Invoice 2026-0042",
    previewIssuer: "Novák Design s.r.o. · IČO 01234567",
    previewBuyer: "Ateliér Stromovka a.s.",
    previewDue: "Due in 14 days · QR Platba",
    previewStatus: "Paid",
    selfHostAction: "Get the Android app",
    developersCta: "For developers: API & MCP",
    githubCta: "Kvitbit on GitHub",
  },
  pl: {
    workflow: "Od pierwszej faktury do zapłaty",
    draft:
      "Rozliczasz pracę za ostatni miesiąc? Wybierz klienta z kontaktów lub wyszukaj firmę po czeskim numerze identyfikacyjnym (IČO). W wersji roboczej wpisz liczbę godzin i stawkę godzinową. Często wykonywane usługi zapisz w cenniku, aby ponownie wykorzystać ich nazwy i ceny.",
    send: "Przed wystawieniem faktury sprawdź kwotę, walutę, konto bankowe i termin płatności. Wybierz język dokumentu dla klienta. Wyślij fakturę e-mailem lub udostępnij link. Klient może bez logowania pobrać plik PDF i zeskanować kod QR w aplikacji bankowej, aby wypełnić dane przelewu.",
    paid: "Gdy pieniądze wpłyną na konto, zapisz datę i kwotę wpłaty na fakturze. Jeśli klient płaci w ratach, rejestruj każdą wpłatę oddzielnie. Przy fakturze zobaczysz, ile pozostało do zapłaty. Do comiesięcznych rozliczeń możesz przygotować szablon lub ustawić faktury cykliczne.",
    androidCta: "Aplikacja na Androida",
    pwaCta: "Otwórz wersję mobilną (/app/)",
    featuresHeading: "Wszystko, czego potrzebujesz do bezbłędnego fakturowania",
    previewLabel: "Podgląd dokumentu",
    previewNumber: "Faktura 2026-0042",
    previewIssuer: "Novák Design s.r.o. · IČO 01234567",
    previewBuyer: "Ateliér Stromovka a.s.",
    previewDue: "Termin płatności 14 dni · QR Platba",
    previewStatus: "Opłacony",
    selfHostAction: "Pobierz aplikację na Androida",
    developersCta: "Dla deweloperów: API i MCP",
    githubCta: "Kvitbit na GitHubie",
  },
  sk: {
    workflow: "Od prvej faktúry po úhradu",
    draft:
      "Fakturujete prácu za posledný mesiac? Vyberte odberateľa z kontaktov alebo ho vyhľadajte podľa IČO. Do konceptu zadajte počet hodín a hodinovú sadzbu. Často poskytované služby si uložte do cenníka, aby ste nabudúce nemuseli prepisovať názvy ani ceny.",
    send: "Pred vystavením skontrolujte sumu, menu, bankový účet a dátum splatnosti. Vyberte jazyk dokladu pre odberateľa. Faktúru potom môžete poslať e-mailom alebo zdieľať odkaz. Zákazník si cez odkaz bez prihlásenia stiahne PDF a načíta platobné údaje pomocou QR kódu v bankovej aplikácii.",
    paid: "Keď peniaze prídu na účet, zapíšte k faktúre dátum a sumu platby. Ak zákazník platí po častiach, evidujte každú úhradu zvlášť. Pri faktúre uvidíte, koľko ešte zostáva doplatiť. Na pravidelnú mesačnú fakturáciu si môžete pripraviť šablónu alebo nastaviť opakovanie.",
    androidCta: "Aplikácia pre Android",
    pwaCta: "Otvoriť mobilný web (/app/)",
    featuresHeading: "Všetko, čo potrebujete na bezchybnú fakturáciu",
    previewLabel: "Ukážka dokladu",
    previewNumber: "Faktúra 2026-0042",
    previewIssuer: "Novák Design s.r.o. · IČO 01234567",
    previewBuyer: "Ateliér Stromovka a.s.",
    previewDue: "Splatnosť 14 dní · QR Platba",
    previewStatus: "Uhradené",
    selfHostAction: "Stiahnuť aplikáciu pre Android",
    developersCta: "Pre vývojárov: API a MCP",
    githubCta: "Kvitbit na GitHube",
  },
  uk: {
    workflow: "Від першого рахунку до оплати",
    draft:
      "Виставляєте рахунок за роботу минулого місяця? Виберіть клієнта з контактів або знайдіть компанію за чеським ідентифікаційним номером (IČO). У чернетці вкажіть кількість годин і погодинну ставку. Збережіть типові послуги в прайс-листі, щоб наступного разу не вводити назви й ціни знову.",
    send: "Перед виставленням рахунку перевірте суму, валюту, банківські реквізити й термін оплати. Виберіть мову документа для клієнта. Надішліть рахунок електронною поштою або поділіться посиланням. За ним клієнт без входу в систему зможе завантажити PDF і відсканувати QR-код у банківському застосунку, щоб заповнити реквізити платежу.",
    paid: "Коли гроші надійдуть на рахунок, запишіть дату й суму платежу в рахунку-фактурі. Якщо клієнт платить частинами, записуйте кожен платіж окремо. Так ви бачитимете, скільки ще залишилося сплатити. Для щомісячних рахунків можна підготувати шаблон або налаштувати повторення.",
    androidCta: "Застосунок для Android",
    pwaCta: "Відкрити мобільну версію (/app/)",
    featuresHeading: "Усе необхідне для бездоганного виставлення рахунків",
    previewLabel: "Попередній перегляд документа",
    previewNumber: "Рахунок-фактура 2026-0042",
    previewIssuer: "Novák Design s.r.o. · IČO 01234567",
    previewBuyer: "Ateliér Stromovka a.s.",
    previewDue: "Термін оплати 14 днів · QR Platba",
    previewStatus: "Оплачено",
    selfHostAction: "Завантажити застосунок для Android",
    developersCta: "Для розробників: API та MCP",
    githubCta: "Kvitbit на GitHub",
  },
  vi: {
    workflow: "Từ hóa đơn đầu tiên đến khi nhận tiền",
    draft:
      "Bạn cần lập hóa đơn cho công việc tháng trước? Chọn khách hàng trong danh bạ hoặc tìm công ty theo mã số doanh nghiệp Séc (IČO). Nhập số giờ làm việc và đơn giá mỗi giờ vào bản nháp. Lưu các dịch vụ thường dùng vào bảng giá để lần sau không phải nhập lại tên và giá.",
    send: "Trước khi phát hành, hãy kiểm tra tổng tiền, loại tiền, tài khoản ngân hàng và hạn thanh toán. Chọn ngôn ngữ hóa đơn cho khách hàng. Gửi hóa đơn qua email hoặc chia sẻ đường dẫn. Khách hàng có thể mở đường dẫn mà không cần đăng nhập, tải bản PDF và quét mã QR trong ứng dụng ngân hàng để điền thông tin chuyển khoản.",
    paid: "Khi tiền về tài khoản, hãy ghi ngày và số tiền đã nhận vào hóa đơn. Nếu khách hàng trả thành nhiều đợt, hãy ghi riêng từng khoản để biết số tiền còn phải thu. Với công việc tính phí hằng tháng, bạn có thể lưu mẫu hoặc thiết lập hóa đơn định kỳ.",
    androidCta: "Ứng dụng Android",
    pwaCta: "Mở bản web di động (/app/)",
    featuresHeading: "Mọi thứ bạn cần để lập hóa đơn đúng quy định",
    previewLabel: "Xem trước chứng từ",
    previewNumber: "Hóa đơn 2026-0042",
    previewIssuer: "Novák Design s.r.o. · IČO 01234567",
    previewBuyer: "Ateliér Stromovka a.s.",
    previewDue: "Hạn thanh toán 14 ngày · QR Platba",
    previewStatus: "Đã thanh toán",
    selfHostAction: "Tải ứng dụng Android",
    developersCta: "Dành cho nhà phát triển: API và MCP",
    githubCta: "Kvitbit trên GitHub",
  },
});

const FEATURES: ReadonlyArray<{
  readonly icon: IconName;
  readonly titleKey:
    | "public.landing.feature.compliance.title"
    | "public.landing.feature.ares.title"
    | "public.landing.feature.qr.title"
    | "public.landing.feature.fx.title"
    | "public.landing.feature.mobile.title"
    | "public.landing.feature.mcp.title";
  readonly bodyKey:
    | "public.landing.feature.compliance.body"
    | "public.landing.feature.ares.body"
    | "public.landing.feature.qr.body"
    | "public.landing.feature.fx.body"
    | "public.landing.feature.mobile.body"
    | "public.landing.feature.mcp.body";
}> = [
  {
    icon: "documents",
    titleKey: "public.landing.feature.compliance.title",
    bodyKey: "public.landing.feature.compliance.body",
  },
  {
    icon: "search",
    titleKey: "public.landing.feature.ares.title",
    bodyKey: "public.landing.feature.ares.body",
  },
  {
    icon: "check",
    titleKey: "public.landing.feature.qr.title",
    bodyKey: "public.landing.feature.qr.body",
  },
  {
    icon: "reports",
    titleKey: "public.landing.feature.fx.title",
    bodyKey: "public.landing.feature.fx.body",
  },
  {
    icon: "expenses",
    titleKey: "public.landing.feature.mobile.title",
    bodyKey: "public.landing.feature.mobile.body",
  },
  {
    icon: "key",
    titleKey: "public.landing.feature.mcp.title",
    bodyKey: "public.landing.feature.mcp.body",
  },
];

const FetchConfig = defineApiCommand({
  message: Message,
  name: "PublicLandingFetchConfig",
  args: { seq: Remote.Seq },
  execute: ({ seq }) =>
    callApi(
      getPublicConfig,
      (cfg) => Message.GotConfig({ seq, config: cfg }),
      (failure) => Message.FailedConfig({ seq, failure }),
    ),
});

const initImpl = (route: Route, _ctx: PageContext): PageReturn<Model, Message> => {
  const config = Remote.load(Remote.idle);
  const seq = Remote.seqOf(config);
  return {
    model: { route, config },
    commands: [FetchConfig({ seq })],
  };
};

export const init: {
  (_ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const updateImpl = (
  model: Model,
  message: Message,
  _ctx: PageContext,
): PageReturn<Model, Message> =>
  Message.match(message, {
    GotConfig: ({ seq, config }) => ({
      model: { ...model, config: Remote.succeed(model.config, seq, config) },
    }),
    FailedConfig: ({ seq, failure }) => ({
      model: { ...model, config: Remote.fail(model.config, seq, failure) },
    }),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

export const update: {
  (message: Message, _ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (_model: Model, ctx: PageContext): string =>
  translator(ctx.locale).t("public.landing.documentTitle");

export const title: {
  (ctx: PageContext): (_model: Model) => string;
  (_model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const viewImpl = (model: Model, ctx: PageContext, _send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const signUpEnabled = Remote.dataOf(model.config)?.features.signUp ?? true;
  const sampleAmount = Format.moneyDisplay(ctx.locale, { amount: "48400.00", currency: "CZK" });

  return (
    <div class="flex flex-col gap-12 pb-16" data-slot="landing">
      <section
        class="kb-pattern relative border-b border-outline-variant bg-surface-container-low px-4 py-8 @[761px]:px-7 @[761px]:py-14"
        data-slot="landing-hero"
      >
        <div class="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] items-center gap-9 @[761px]:grid-cols-[minmax(0,1.25fr)_minmax(0,0.9fr)]">
          <div class="flex flex-col gap-4.5 rounded-panel border border-outline-variant bg-[color-mix(in_srgb,var(--md-sys-color-surface)_92%,transparent)] p-7">
            <div class={ui.row}>
              <Lockup layout="horizontal" height={32} />
            </div>
            <span class={cn(ui.small, ui.muted)} data-slot="landing-tagline">
              {t.t("app.tagline")}
            </span>
            <h1
              class="font-display text-[clamp(1.85rem,3.4vw,2.5rem)] leading-[1.15] tracking-[-0.02em] text-on-surface"
              data-slot="landing-title"
            >
              {`${t.t("app.name")} · ${t.t("public.landing.documentTitle")}`}
            </h1>
            <p class="max-w-[54ch] text-base leading-normal text-on-surface-variant">
              {t.t("public.landing.subtitle")}
            </p>
            {!signUpEnabled && <Banner text={t.t("public.landing.signUpDisabled")} tone="info" />}
            {landingActions(ctx, t, signUpEnabled)}
          </div>
          <aside
            class="flex flex-col gap-3.5 rounded-panel border border-outline-variant bg-surface-container-lowest p-5"
            aria-label={local(ctx.locale, "previewLabel")}
          >
            <div class={ui.spread}>
              <strong>{local(ctx.locale, "previewNumber")}</strong>
              <Badge label={local(ctx.locale, "previewStatus")} tone="paid" />
            </div>
            <span class={cn(ui.small, ui.muted)}>{local(ctx.locale, "previewIssuer")}</span>
            <Separator />
            <div class={ui.spread}>
              <span class={ui.small}>{local(ctx.locale, "previewBuyer")}</span>
              <span class={cn("font-display text-2xl leading-7.5", ui.num)}>
                {sampleAmount.text}
              </span>
            </div>
            <span class={ui.footnote}>{local(ctx.locale, "previewDue")}</span>
          </aside>
        </div>
      </section>
      <section class="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 @[761px]:px-7">
        <h2>{local(ctx.locale, "featuresHeading")}</h2>
        <div class="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-4">
          {Arr.map(FEATURES, (f) => (
            <Card>
              <div class="flex flex-col gap-2">
                <span class="inline-flex size-9 items-center justify-center rounded-control bg-surface-container text-primary">
                  <Icon name={f.icon} size={20} />
                </span>
                <h3>{t.t(f.titleKey)}</h3>
                <p class={ui.muted}>{t.t(f.bodyKey)}</p>
              </div>
            </Card>
          ))}
        </div>
      </section>
      <section class="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 @[761px]:px-7">
        <h2>{local(ctx.locale, "workflow")}</h2>
        <ol class="grid list-decimal gap-6 pl-5 leading-relaxed marker:font-bold @[900px]:grid-cols-3 @[900px]:gap-10">
          <li>{local(ctx.locale, "draft")}</li>
          <li>{local(ctx.locale, "send")}</li>
          <li>{local(ctx.locale, "paid")}</li>
        </ol>
        <div class="flex flex-col gap-3 rounded-panel border border-outline-variant bg-surface-container-low px-6 py-5 [&_a]:underline">
          <div class={ui.row}>
            <a href={href({ _tag: "AndroidDownload" })}>{local(ctx.locale, "selfHostAction")}</a>
            <a href="/app/">{local(ctx.locale, "pwaCta")}</a>
          </div>
          <p>
            {t.t("public.landing.selfHosted")}{" "}
            <a href={GITHUB_ORG_URL}>{local(ctx.locale, "githubCta")}</a>
          </p>
          <nav class={ui.row} aria-label={local(ctx.locale, "developersCta")}>
            <a href={href({ _tag: "DeveloperDocs", page: "developers" })}>
              {local(ctx.locale, "developersCta")}
            </a>
            {Arr.map(
              DEVELOPER_DOCS,
              (page) =>
                page.id !== "developers" && (
                  <a lang="en" href={page.path}>
                    {page.navTitle}
                  </a>
                ),
            )}
          </nav>
        </div>
      </section>
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);

const landingActions = (
  ctx: PageContext,
  t: ReturnType<typeof translator>,
  signUpEnabled: boolean,
) => (
  <div class="mt-1 flex flex-wrap items-center gap-2.5">
    {signUpEnabled && (
      <LinkButton
        label={t.t("public.landing.cta.signUp")}
        href={href({ _tag: "SignUp" })}
        variant="primary"
      />
    )}
    <LinkButton
      label={t.t("public.landing.cta.signIn")}
      href={href({ _tag: "SignIn" })}
      variant={signUpEnabled ? "secondary" : "primary"}
    />
    <LinkButton
      label={local(ctx.locale, "androidCta")}
      href={href({ _tag: "AndroidDownload" })}
      variant="ghost"
    />
  </div>
);
