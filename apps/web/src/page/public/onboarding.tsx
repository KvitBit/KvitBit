/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * Screen 07 — 5-Step Workspace Onboarding Wizard (/onboarding).
 * Step 1: Issuing Entity + IČO ARES auto-fill
 * Step 2: Tax Regime (non_vat_payer | vat_payer | identified_person)
 * Step 3: Bank Account (Czech account -> IBAN helper, BIC, currency; optional with QR warning)
 * Step 4: Numbering Defaults (invoice/proforma/PTD/credit note patterns + live preview)
 * Step 5: Live Miniature Invoice Preview + Create Workspace API -> ReloadSession + Navigate
 */
import {
  BankAccountInput,
  CurrencyCode,
  Locale as DomainLocale,
  ISO_CURRENCY_OPTIONS,
  IsoDate,
  IssuingEntityPatch,
  isIsoCurrencyCode,
  ProvisionWorkspaceInput,
  RegistryResult,
  TaxRegime,
  WorkspaceSlug,
  WorkspaceView,
} from "@kvitbit/domain";
import { Numbering } from "@kvitbit/domain/engines";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Api, Format, I18n } from "@kvitbit/ui-port";
import { type KeyValueService, LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type Client, Failure } from "../../app/api";
import { apiCommand, browserCommand, defineApiCommand } from "../../app/commands";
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
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  ActionButton,
  Amount,
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  Dl,
  Input,
  Mono,
  PageHeader,
  SelectField,
  Separator,
  TextField,
} from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import { importHref } from "../import/access";
import { callApi, failureMessage, slugifyName } from "./_shared";

export const Route = RouteCases.Onboarding;
export type Route = typeof Route.Type;

const AresRemote = Remote.remoteSchema(RegistryResult);

export const Model = Schema.Struct({
  route: Route,
  step: Schema.Int,
  // Step 1: Issuing Entity
  ico: Schema.String,
  legalName: Schema.String,
  workspaceName: Schema.String,
  slug: Schema.String,
  slugEdited: Schema.Boolean,
  dic: Schema.String,
  street: Schema.String,
  city: Schema.String,
  postalCode: Schema.String,
  country: Schema.String,
  legalForm: Schema.String,
  registerEntry: Schema.String,
  ares: AresRemote,
  // Step 2: Tax Regime
  taxRegime: TaxRegime,
  // Step 3: Bank Account
  czechAccount: Schema.String,
  iban: Schema.String,
  bic: Schema.String,
  bankCurrency: CurrencyCode,
  // Step 4: Numbering & Defaults
  invoicePattern: Schema.String,
  proformaPattern: Schema.String,
  ptdPattern: Schema.String,
  creditNotePattern: Schema.String,
  invoiceStart: Schema.String,
  proformaStart: Schema.String,
  ptdStart: Schema.String,
  creditNoteStart: Schema.String,
  defaultCurrency: CurrencyCode,
  defaultLanguage: DomainLocale,
  // Step 5: Submit & idempotent atomic provisioning
  stepError: Schema.NullOr(Schema.String),
  submitSeq: Remote.Seq,
  submitting: Schema.Boolean,
  submitFailure: Schema.NullOr(Failure),
  provisionRequestKey: Schema.NullOr(Schema.String),
  provisioned: Schema.Boolean,
  draftReady: Schema.Boolean,
  interruptedWrite: Schema.Boolean,
  importAfterSetup: Schema.optionalKey(Schema.Boolean),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  RestoredDraft: { draft: Schema.NullOr(Model) },
  SavedDraft: {},
  ClickedStep: { step: Schema.Int },
  ClickedNext: {},
  ClickedBack: {},
  ChangedField: {
    field: Schema.Literals([
      "ico",
      "legalName",
      "workspaceName",
      "slug",
      "dic",
      "street",
      "city",
      "postalCode",
      "country",
      "legalForm",
      "registerEntry",
      "czechAccount",
      "iban",
      "bic",
      "invoicePattern",
      "proformaPattern",
      "ptdPattern",
      "creditNotePattern",
      "invoiceStart",
      "proformaStart",
      "ptdStart",
      "creditNoteStart",
    ]),
    value: Schema.String,
  },
  PastedAddress: {
    street: Schema.String,
    city: Schema.String,
    postalCode: Schema.String,
  },
  SelectedTaxRegime: { regime: TaxRegime },
  SelectedBankCurrency: { currency: CurrencyCode },
  SelectedDefaultCurrency: { currency: CurrencyCode },
  SelectedDefaultLanguage: { language: DomainLocale },
  ClickedLookupAres: {},
  GotAres: { seq: Remote.Seq, result: RegistryResult },
  FailedAres: { seq: Remote.Seq, failure: Failure },
  ClickedCreateWorkspace: {},
  ClickedCreateAndImport: {},
  GotProvisionRequestKey: {
    seq: Remote.Seq,
    requestKey: Schema.String,
  },
  CompletedProvision: { seq: Remote.Seq, workspace: WorkspaceView },
  FailedProvision: { seq: Remote.Seq, failure: Failure },
});
export type Message = typeof Message.Type;

const onboardingDraftKey = (userId: string) => `kb.onboarding.v1.${userId}`;
const draftKey = (ctx: PageContext) =>
  ctx.session._tag === "SignedIn" ? onboardingDraftKey(ctx.session.user.id) : null;

const DraftJson = Schema.fromJsonString(Model);
const decodeDraft = Schema.decodeUnknownOption(DraftJson);
const encodeDraft = Schema.encodeEffect(DraftJson);

const readDraft = (key: string) =>
  apiCommand(
    Message,
    "OnboardingReadDraft",
    Effect.flatMap(LocalStore, (store) => store.keyValue.get("session", key)).pipe(
      Effect.map((stored) => stored.pipe(Option.flatMap(decodeDraft), Option.getOrNull)),
      Effect.map((draft) => Message.RestoredDraft({ draft })),
    ),
  );

/** Takes the key-value store directly: it also runs inside an online call, which has no services. */
const storeDraft = Effect.fn("storeOnboardingDraft")(
  function* (keyValue: KeyValueService, key: string | null, model: Model) {
    if (key === null) return;
    if (model.provisioned) {
      yield* keyValue.remove("session", key);
      return;
    }
    const json = yield* encodeDraft({
      ...model,
      ares: Remote.idle,
      stepError: null,
      submitFailure: null,
    });
    yield* keyValue.set("session", key, json);
  },
  (write) => Effect.ignore(write),
);

const local = copy({
  cs: {
    stepPreview: "Náhled a potvrzení",
    icoInvalid: "Zadejte platné 8místné IČO.",
    nameRequired: "Zadejte název firmy nebo podnikatele.",
    dissolvedWarning: "Pozor: společnost má v ARES datum zániku {date}.",
    czechAccountLabel: "České číslo účtu (např. 123456789/0100)",
    czechAccountHint: "Automaticky převedeme na IBAN.",
    ibanInvalid: "Zadejte platný IBAN.",
    bicInvalid: "Zadejte platný BIC.",
    slugInvalid: "Adresa prostoru musí mít 3 až 40 znaků.",
    legalForm: "Právní forma",
    documentType: "Typ dokladu",
    startNumber: "Počáteční číslo",
    firstNumbers: "První čísla",
    invalidStart: "Zadejte 1 nebo více",
    invalidPattern: "Uveďte N pro počítadlo",
    patternTooLong: "Nejvýše 20 znaků",
    defaultsIntro: "Použije se automaticky pro nové doklady.",
    seriesInvalid: "Zadejte vzor a kladné celé počáteční číslo pro každou řadu.",
    defaultCurrency: "Výchozí měna",
    defaultLanguage: "Výchozí jazyk dokladů",
    previewHeading: "Živý náhled faktury",
    previewIntro:
      "Takto budou vypadat vaše vystavené doklady. Vše můžete kdykoli upravit v Nastavení.",
    sampleCustomer: "Ukázkový odběratel s.r.o.",
    sampleLine: "Konzultační služby",
    qrIncluded: "QR Platba připravena",
    qrMissing: "Bez bankovního účtu (bez QR kódu)",
    workspaceCreated: "Pracovní prostor byl vytvořen.",
    step4Title: "Číslování a výchozí nastavení",
    createAndImport: "Vytvořit prostor a importovat data",
  },
  en: {
    stepPreview: "Preview & finish",
    icoInvalid: "Enter a valid 8-digit Czech company ID (IČO).",
    nameRequired: "Enter your business name to continue.",
    dissolvedWarning: "Warning: ARES lists a dissolution date of {date} for this company.",
    czechAccountLabel: "Czech account number (e.g. 123456789/0100)",
    czechAccountHint: "Automatically converted to IBAN.",
    ibanInvalid: "Enter a valid IBAN.",
    bicInvalid: "Enter a valid BIC.",
    slugInvalid: "Use 3 to 40 characters for the workspace address.",
    legalForm: "Legal form",
    documentType: "Document type",
    startNumber: "Starting number",
    firstNumbers: "First numbers",
    invalidStart: "Enter 1 or higher",
    invalidPattern: "Include N for counter",
    patternTooLong: "At most 20 characters",
    defaultsIntro: "Applied automatically to new documents.",
    seriesInvalid: "Enter a pattern and a positive whole starting number for each series.",
    defaultCurrency: "Default currency",
    defaultLanguage: "Default document language",
    previewHeading: "Live miniature invoice preview",
    previewIntro:
      "This is how your issued documents will look. You can adjust every setting later.",
    sampleCustomer: "Sample Customer s.r.o.",
    sampleLine: "Consulting services",
    qrIncluded: "QR payment ready",
    qrMissing: "No bank account (no QR code)",
    workspaceCreated: "Workspace created.",
    step4Title: "Numbering and defaults",
    createAndImport: "Create workspace and import data",
  },
  pl: {
    stepPreview: "Podgląd i zakończenie",
    icoInvalid: "Podaj prawidłowy 8-cyfrowy numer IČO.",
    nameRequired: "Podaj nazwę firmy, aby kontynuować.",
    dissolvedWarning: "Uwaga: ARES podaje dla tej firmy datę rozwiązania {date}.",
    czechAccountLabel: "Czeski numer rachunku (np. 123456789/0100)",
    czechAccountHint: "Automatycznie przekształcimy go na IBAN.",
    ibanInvalid: "Podaj prawidłowy IBAN.",
    bicInvalid: "Podaj prawidłowy BIC.",
    slugInvalid: "Adres przestrzeni musi mieć od 3 do 40 znaków.",
    legalForm: "Forma prawna",
    documentType: "Typ dokumentu",
    startNumber: "Numer początkowy",
    firstNumbers: "Pierwsze numery",
    invalidStart: "Podaj 1 lub więcej",
    invalidPattern: "Dodaj N jako licznik",
    patternTooLong: "Maksymalnie 20 znaków",
    defaultsIntro: "Stosowane automatycznie do nowych dokumentów.",
    seriesInvalid: "Dla każdej serii podaj wzór i dodatni całkowity numer początkowy.",
    defaultCurrency: "Domyślna waluta",
    defaultLanguage: "Domyślny język dokumentów",
    previewHeading: "Podgląd faktury na żywo",
    previewIntro:
      "Tak będą wyglądać Twoje wystawione dokumenty. Wszystko możesz w każdej chwili zmienić w Ustawieniach.",
    sampleCustomer: "Przykładowy Klient s.r.o.",
    sampleLine: "Usługi konsultingowe",
    qrIncluded: "QR Platba gotowa",
    qrMissing: "Bez rachunku bankowego (bez kodu QR)",
    workspaceCreated: "Przestrzeń robocza została utworzona.",
    step4Title: "Numeracja i ustawienia domyślne",
    createAndImport: "Utwórz przestrzeń i zaimportuj dane",
  },
  sk: {
    stepPreview: "Náhľad a potvrdenie",
    icoInvalid: "Zadajte platné 8-miestne IČO.",
    nameRequired: "Zadajte názov firmy alebo podnikateľa.",
    dissolvedWarning: "Pozor: spoločnosť má v ARES dátum zániku {date}.",
    czechAccountLabel: "České číslo účtu (napr. 123456789/0100)",
    czechAccountHint: "Automaticky prevedieme na IBAN.",
    ibanInvalid: "Zadajte platný IBAN.",
    bicInvalid: "Zadajte platný BIC.",
    slugInvalid: "Adresa priestoru musí mať 3 až 40 znakov.",
    legalForm: "Právna forma",
    documentType: "Typ dokladu",
    startNumber: "Počiatočné číslo",
    firstNumbers: "Prvé čísla",
    invalidStart: "Zadajte 1 alebo viac",
    invalidPattern: "Uveďte N pre počítadlo",
    patternTooLong: "Najviac 20 znakov",
    defaultsIntro: "Použije sa automaticky pre nové doklady.",
    seriesInvalid: "Pre každý rad zadajte vzor a kladné celé počiatočné číslo.",
    defaultCurrency: "Predvolená mena",
    defaultLanguage: "Predvolený jazyk dokladov",
    previewHeading: "Živý náhľad faktúry",
    previewIntro:
      "Takto budú vyzerať vaše vystavené doklady. Všetko môžete kedykoľvek upraviť v Nastaveniach.",
    sampleCustomer: "Ukážkový odberateľ s.r.o.",
    sampleLine: "Konzultačné služby",
    qrIncluded: "QR Platba pripravená",
    qrMissing: "Bez bankového účtu (bez QR kódu)",
    workspaceCreated: "Pracovný priestor bol vytvorený.",
    step4Title: "Číslovanie a predvolené nastavenia",
    createAndImport: "Vytvoriť priestor a importovať údaje",
  },
  uk: {
    stepPreview: "Перегляд і завершення",
    icoInvalid: "Введіть дійсний 8-значний IČO.",
    nameRequired: "Введіть назву компанії, щоб продовжити.",
    dissolvedWarning: "Увага: у реєстрі ARES для цієї компанії зазначено дату ліквідації {date}.",
    czechAccountLabel: "Чеський номер рахунку (напр. 123456789/0100)",
    czechAccountHint: "Автоматично перетворюється на IBAN.",
    ibanInvalid: "Введіть дійсний IBAN.",
    bicInvalid: "Введіть дійсний BIC.",
    slugInvalid: "Адреса робочого простору має містити від 3 до 40 символів.",
    legalForm: "Організаційно-правова форма",
    documentType: "Тип документа",
    startNumber: "Початковий номер",
    firstNumbers: "Перші номери",
    invalidStart: "Введіть 1 або більше",
    invalidPattern: "Додайте N для лічильника",
    patternTooLong: "Не більше 20 символів",
    defaultsIntro: "Застосовується автоматично до нових документів.",
    seriesInvalid: "Для кожної серії введіть шаблон і додатний цілий початковий номер.",
    defaultCurrency: "Типова валюта",
    defaultLanguage: "Типова мова документів",
    previewHeading: "Живий попередній перегляд рахунку",
    previewIntro:
      "Так виглядатимуть ваші виставлені документи. Усе можна будь-коли змінити в налаштуваннях.",
    sampleCustomer: "Зразковий клієнт s.r.o.",
    sampleLine: "Консультаційні послуги",
    qrIncluded: "QR Platba готовий",
    qrMissing: "Без банківського рахунку (без QR-коду)",
    workspaceCreated: "Робочий простір створено.",
    step4Title: "Нумерація та типові налаштування",
    createAndImport: "Створити робочий простір та імпортувати дані",
  },
  vi: {
    stepPreview: "Xem trước và hoàn tất",
    icoInvalid: "Nhập mã số doanh nghiệp (IČO) hợp lệ gồm 8 chữ số.",
    nameRequired: "Nhập tên doanh nghiệp để tiếp tục.",
    dissolvedWarning: "Cảnh báo: ARES ghi nhận ngày giải thể của công ty này là {date}.",
    czechAccountLabel: "Số tài khoản Séc (ví dụ 123456789/0100)",
    czechAccountHint: "Tự động chuyển đổi sang IBAN.",
    ibanInvalid: "Nhập IBAN hợp lệ.",
    bicInvalid: "Nhập BIC hợp lệ.",
    slugInvalid: "Địa chỉ không gian làm việc phải có từ 3 đến 40 ký tự.",
    legalForm: "Loại hình pháp lý",
    documentType: "Loại chứng từ",
    startNumber: "Số bắt đầu",
    firstNumbers: "Các số đầu tiên",
    invalidStart: "Nhập 1 trở lên",
    invalidPattern: "Thêm N làm bộ đếm",
    patternTooLong: "Tối đa 20 ký tự",
    defaultsIntro: "Tự động áp dụng cho chứng từ mới.",
    seriesInvalid: "Nhập mẫu số và số bắt đầu là số nguyên dương cho từng dãy đánh số.",
    defaultCurrency: "Tiền tệ mặc định",
    defaultLanguage: "Ngôn ngữ chứng từ mặc định",
    previewHeading: "Xem trước hóa đơn trực tiếp",
    previewIntro:
      "Chứng từ bạn phát hành sẽ trông như thế này. Bạn có thể điều chỉnh mọi cài đặt sau.",
    sampleCustomer: "Khách hàng Mẫu s.r.o.",
    sampleLine: "Dịch vụ tư vấn",
    qrIncluded: "QR Platba đã sẵn sàng",
    qrMissing: "Không có tài khoản ngân hàng (không có mã QR)",
    workspaceCreated: "Đã tạo không gian làm việc.",
    step4Title: "Đánh số và mặc định",
    createAndImport: "Tạo không gian làm việc và nhập dữ liệu",
  },
});

const ProvisionWorkspaceArgs = Schema.Struct({
  draftKey: Schema.NullOr(Schema.String),
  draft: Model,
  seq: Remote.Seq,
  idempotencyKey: Schema.String,
  payload: ProvisionWorkspaceInput,
});

const LookupAresCmd = defineApiCommand({
  message: Message,
  name: "OnboardingLookupAres",
  args: { ico: Schema.String, seq: Remote.Seq },
  execute: ({ ico, seq }) =>
    callApi(
      (client) => client.registry.lookupCompany({ params: { ico } }),
      (result) => Message.GotAres({ seq, result }),
      (failure) => Message.FailedAres({ seq, failure }),
    ),
});

const ProvisionWorkspaceCmd = defineApiCommand({
  message: Message,
  name: "OnboardingProvisionWorkspace",
  args: ProvisionWorkspaceArgs.fields,
  execute: Effect.fn("provision workspace")(function* ({
    draftKey: currentDraftKey,
    draft,
    seq,
    idempotencyKey,
    payload,
  }: typeof ProvisionWorkspaceArgs.Type) {
    const store = yield* LocalStore;
    yield* storeDraft(store.keyValue, currentDraftKey, draft);
    return yield* callApi(
      Effect.fn("call provision workspace")(function* (client: Client) {
        const workspace = yield* client.myWorkspaces.provision({
          headers: Api.idempotencyHeaders(idempotencyKey),
          payload,
        });
        yield* storeDraft(store.keyValue, currentDraftKey, { ...draft, provisioned: true });
        return workspace;
      }),
      (workspace) => Message.CompletedProvision({ seq, workspace }),
      (failure) => Message.FailedProvision({ seq, failure }),
    );
  }),
});

const setupSeries = [
  {
    kind: "invoice",
    name: "Invoices",
    pattern: "invoicePattern",
    start: "invoiceStart",
  },
  {
    kind: "proforma",
    name: "Proformas",
    pattern: "proformaPattern",
    start: "proformaStart",
  },
  {
    kind: "payment_tax_document",
    name: "Payment tax documents",
    pattern: "ptdPattern",
    start: "ptdStart",
  },
  {
    kind: "credit_note",
    name: "Credit notes",
    pattern: "creditNotePattern",
    start: "creditNoteStart",
  },
] as const;

const eligibleSeries = (taxRegime: TaxRegime) =>
  Arr.filter(
    setupSeries,
    ({ kind }) => kind !== "payment_tax_document" || taxRegime === "vat_payer",
  );

const buildIssuingEntityPatch = (model: Model): IssuingEntityPatch =>
  IssuingEntityPatch.make({
    name: Str.trim(model.legalName),
    ico: Str.trim(model.ico) || null,
    dic: Str.trim(model.dic) || null,
    legalForm: Str.trim(model.legalForm) || null,
    registerEntry: Str.trim(model.registerEntry) || null,
    address: {
      street: Str.trim(model.street),
      city: Str.trim(model.city),
      postalCode: Str.trim(model.postalCode),
      country: Str.toUpperCase(Str.trim(model.country)) || "CZ",
    },
  });

const buildBankAccountInput = (model: Model): BankAccountInput | undefined => {
  const rawIban = Str.toUpperCase(Str.replace(/\s+/g, "")(model.iban));
  if (rawIban === "") return undefined;
  return BankAccountInput.make({
    iban: rawIban,
    bic: Str.toUpperCase(Str.trim(model.bic)) || null,
    currency: model.bankCurrency,
    isDefault: true,
  });
};

const buildProvisionPayload = (model: Model): ProvisionWorkspaceInput => {
  const slug = model.slugEdited ? Str.trim(model.slug) : "";
  const workspaceDetails = {
    name: Str.trim(model.workspaceName) || Str.trim(model.legalName),
    taxRegime: model.taxRegime,
    defaults: { currency: model.defaultCurrency, language: model.defaultLanguage },
  };
  const workspace =
    slug === "" ? workspaceDetails : { ...workspaceDetails, slug: WorkspaceSlug.make(slug) };
  const issuingEntity = buildIssuingEntityPatch(model);
  const bankAccount = buildBankAccountInput(model);
  const series = Arr.map(eligibleSeries(model.taxRegime), (entry) => ({
    kind: entry.kind,
    name: entry.name,
    pattern: Str.trim(model[entry.pattern]),
    nextNumber: Number(model[entry.start]),
    isDefault: true,
  }));
  return bankAccount === undefined
    ? { workspace, issuingEntity, series }
    : { workspace, issuingEntity, bankAccount, series };
};

const clampStep = (n: number | undefined): number => {
  if (n === undefined || Number.isNaN(n)) return 1;
  return Math.max(1, Math.min(5, Math.trunc(n)));
};

const wholeNumberText = /^\d+$/;
const SAMPLE_DATE = IsoDate.make("2026-01-01");

type SeriesValidationIssue = "start" | "pattern" | "tooLong" | null;

const validStartNumber = (start: string): boolean =>
  wholeNumberText.test(start) && Result.isSuccess(Numbering.checkNextCounter(1, Number(start)));

const patternReason = (pattern: string): string | undefined => {
  const parsed = Numbering.parsePattern(pattern);
  return Result.isFailure(parsed) ? parsed.failure.issues[0]?.params?.["reason"] : undefined;
};

const validPatternSyntax = (pattern: string): boolean => {
  const reason = patternReason(pattern);
  return reason === undefined || reason === "too_long";
};

const seriesValidationIssue = (pattern: string, start: string): SeriesValidationIssue => {
  if (!validStartNumber(start)) return "start";
  const previewed = Numbering.preview(pattern, Number(start), SAMPLE_DATE, 1);
  if (Result.isSuccess(previewed)) return null;
  return previewed.failure.issues[0]?.params?.["reason"] === "too_long" ? "tooLong" : "pattern";
};

const validSeries = (pattern: string, start: string): boolean =>
  seriesValidationIssue(pattern, start) === null;

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => ({
  model: {
    route,
    step: clampStep(route.step),
    ico: "",
    legalName: "",
    workspaceName: "",
    slug: "",
    slugEdited: false,
    dic: "",
    street: "",
    city: "",
    postalCode: "",
    country: "CZ",
    legalForm: "",
    registerEntry: "",
    ares: Remote.idle,
    taxRegime: "non_vat_payer",
    czechAccount: "",
    iban: "",
    bic: "",
    bankCurrency: CurrencyCode.make("CZK"),
    invoicePattern: "YYYY-NNNN",
    proformaPattern: "ZF-YYYY-NNNN",
    ptdPattern: "DD-YYYY-NNNN",
    creditNotePattern: "OD-YYYY-NNNN",
    invoiceStart: "1",
    proformaStart: "1",
    ptdStart: "1",
    creditNoteStart: "1",
    defaultCurrency: CurrencyCode.make("CZK"),
    defaultLanguage: ctx.locale,
    stepError: null,
    submitSeq: 0,
    submitting: false,
    submitFailure: null,
    provisionRequestKey: null,
    provisioned: false,
    draftReady: draftKey(ctx) === null,
    interruptedWrite: false,
  },
  commands:
    ctx.session._tag === "SignedIn" ? [readDraft(onboardingDraftKey(ctx.session.user.id))] : [],
});

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const validateEntityStep = (model: Model, ctx: PageContext): string | null => {
  if (Str.trim(model.legalName) === "") return local(ctx.locale, "nameRequired");
  if (Str.trim(model.ico) !== "" && !Result.isSuccess(Format.validateIco(model.ico)))
    return local(ctx.locale, "icoInvalid");
  if (model.slugEdited && !Schema.is(WorkspaceSlug)(model.slug))
    return local(ctx.locale, "slugInvalid");
  return null;
};

const validateBankStep = (model: Model, ctx: PageContext): string | null => {
  if (Str.trim(model.iban) !== "" && !Result.isSuccess(Format.validateIban(model.iban)))
    return local(ctx.locale, "ibanInvalid");
  if (Str.trim(model.bic) !== "" && !Result.isSuccess(Format.validateBic(model.bic)))
    return local(ctx.locale, "bicInvalid");
  return null;
};

const validateStep = (model: Model, ctx: PageContext): string | null => {
  if (model.step === 1) return validateEntityStep(model, ctx);
  if (model.step === 3) return validateBankStep(model, ctx);
  if (
    model.step === 4 &&
    Arr.some(
      eligibleSeries(model.taxRegime),
      ({ pattern, start }) => !validSeries(Str.trim(model[pattern]), model[start]),
    )
  ) {
    return local(ctx.locale, "seriesInvalid");
  }
  return null;
};

const editingLocked = (model: Model) =>
  !model.draftReady ||
  model.submitting ||
  model.interruptedWrite ||
  model.provisionRequestKey !== null ||
  model.provisioned;

const updateWizard = (
  model: Model,
  message: Message,
  ctx: PageContext,
): PageReturn<Model, Message> =>
  Message.match(message, {
    RestoredDraft: (event) => restoreWizardDraft(model, event),
    SavedDraft: () => ({ model }),
    ClickedStep: (event) => jumpToWizardStep(model, ctx, event),
    ClickedNext: () => advanceWizard(model, ctx),
    ClickedBack: () => ({
      model: model.submitting
        ? model
        : { ...model, step: clampStep(model.step - 1), stepError: null },
    }),
    ChangedField: (event) => changeWizardField(model, event),
    PastedAddress: (event) => pasteWizardAddress(model, event),
    SelectedTaxRegime: ({ regime }) => ({
      model: editingLocked(model) ? model : { ...model, taxRegime: regime, stepError: null },
    }),
    SelectedBankCurrency: ({ currency }) => ({
      model: editingLocked(model) ? model : { ...model, bankCurrency: currency },
    }),
    SelectedDefaultCurrency: ({ currency }) => ({
      model: editingLocked(model) ? model : { ...model, defaultCurrency: currency },
    }),
    SelectedDefaultLanguage: ({ language }) => ({
      model: editingLocked(model) ? model : { ...model, defaultLanguage: language },
    }),
    ClickedLookupAres: () => lookupWizardAres(model, ctx),
    GotAres: (event) => applyAresResult(model, event),
    FailedAres: ({ seq, failure }) => ({
      model: { ...model, ares: Remote.fail(model.ares, seq, failure) },
    }),
    ClickedCreateWorkspace: () => submitWizard(model, ctx, false),
    ClickedCreateAndImport: () => submitWizard(model, ctx, true),
    GotProvisionRequestKey: (event) => applyProvisionRequestKey(model, ctx, event),
    CompletedProvision: (event) => completeWorkspaceProvision(model, event),
    FailedProvision: (event) => failWorkspaceProvision(model, event),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

const changeWizardField = (
  model: Model,
  { field, value }: Extract<Message, { readonly _tag: "ChangedField" }>,
): PageReturn<Model, Message> => {
  if (editingLocked(model)) return { model };
  const next: Model = { ...model, [field]: value, stepError: null, submitFailure: null };
  if (field === "legalName") {
    const wsName =
      model.workspaceName === "" || model.workspaceName === model.legalName
        ? value
        : model.workspaceName;
    return {
      model: {
        ...next,
        workspaceName: wsName,
        slug: model.slugEdited ? model.slug : slugifyName(wsName),
      },
    };
  }
  if (field === "workspaceName" && !model.slugEdited) {
    return { model: { ...next, slug: slugifyName(value) } };
  }
  if (field === "slug") {
    return { model: { ...next, slug: slugifyName(value), slugEdited: value !== "" } };
  }
  if (field === "czechAccount") {
    const parsed = Format.parseCzechAccount(value);
    if (Result.isSuccess(parsed)) {
      return {
        model: {
          ...next,
          iban: Format.formatIban(Format.czechAccountToIban(parsed.success)),
        },
      };
    }
  }
  return { model: next };
};

const pasteWizardAddress = (
  model: Model,
  { street, city, postalCode }: Extract<Message, { readonly _tag: "PastedAddress" }>,
): PageReturn<Model, Message> => {
  if (editingLocked(model)) return { model };
  return {
    model: { ...model, street, city, postalCode, stepError: null, submitFailure: null },
  };
};

const lookupWizardAres = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  if (editingLocked(model)) return { model };
  const check = Format.validateIco(model.ico);
  if (!Result.isSuccess(check)) {
    return { model: { ...model, stepError: local(ctx.locale, "icoInvalid") } };
  }
  const normalized = check.success;
  const ares = Remote.load(model.ares);
  const seq = Remote.seqOf(ares);
  return {
    model: { ...model, ico: normalized, ares, stepError: null },
    commands: [LookupAresCmd({ ico: normalized, seq })],
  };
};

const applyAresResult = (
  model: Model,
  { seq, result }: Extract<Message, { readonly _tag: "GotAres" }>,
): PageReturn<Model, Message> => {
  const ares = Remote.succeed(model.ares, seq, result);
  if (ares === model.ares || ares._tag !== "Loaded" || editingLocked(model)) return { model };
  const wsName = result.name;
  return {
    model: {
      ...model,
      ares,
      ico: result.ico,
      legalName: result.name,
      workspaceName: wsName,
      slug: model.slugEdited ? model.slug : slugifyName(wsName),
      dic: result.dic ?? model.dic,
      street: result.address.street,
      city: result.address.city,
      postalCode: result.address.postalCode,
      country: result.address.country,
      legalForm: result.legalForm,
      registerEntry: result.registerEntry ?? "",
    },
  };
};

const submitWizard = (
  model: Model,
  ctx: PageContext,
  importAfterSetup: boolean,
): PageReturn<Model, Message> => {
  if (!model.draftReady || model.submitting || model.provisioned) return { model };
  for (const step of [1, 3, 4]) {
    const stepError = validateStep({ ...model, step }, ctx);
    if (stepError !== null) return { model: { ...model, step, stepError } };
  }
  const seq = model.submitSeq + 1;
  return {
    model: {
      ...model,
      importAfterSetup,
      submitSeq: seq,
      submitting: true,
      submitFailure: null,
      stepError: null,
    },
    commands: [
      browserCommand(
        "OnboardingProvisionRequestKey",
        Effect.gen(function* () {
          const requestKey = model.provisionRequestKey ?? (yield* Api.uuidV7);
          return Message.GotProvisionRequestKey({ seq, requestKey });
        }),
      ),
    ],
  };
};

const applyProvisionRequestKey = (
  model: Model,
  ctx: PageContext,
  { seq, requestKey }: Extract<Message, { readonly _tag: "GotProvisionRequestKey" }>,
): PageReturn<Model, Message> => {
  if (seq !== model.submitSeq || !model.submitting || model.provisioned) return { model };
  const draft: Model = { ...model, provisionRequestKey: requestKey };
  return {
    model: draft,
    commands: [
      ProvisionWorkspaceCmd({
        draftKey: draftKey(ctx),
        draft,
        seq,
        idempotencyKey: requestKey,
        payload: buildProvisionPayload(draft),
      }),
    ],
  };
};

const invalidStepForFailure = (failure: Failure, currentStep: number): number => {
  if (failure.tag !== "Invalid") return currentStep;
  const path = failure.issues[0]?.path ?? "";
  if (Str.startsWith("bankAccount")(path)) return 3;
  if (Str.startsWith("series")(path)) return 4;
  if (Str.startsWith("issuingEntity")(path) || Str.startsWith("workspace")(path)) return 1;
  return currentStep;
};

const clearProvisionKey = (failure: Failure): boolean =>
  failure.tag === "Invalid" || failure.tag === "Conflict";

const failWorkspaceProvision = (
  model: Model,
  { seq, failure }: Extract<Message, { readonly _tag: "FailedProvision" }>,
): PageReturn<Model, Message> => {
  if (seq !== model.submitSeq || !model.submitting || model.provisioned) return { model };
  return {
    model: {
      ...model,
      step: invalidStepForFailure(failure, model.step),
      submitting: false,
      interruptedWrite: false,
      submitFailure: failure,
      provisionRequestKey: clearProvisionKey(failure) ? null : model.provisionRequestKey,
    },
  };
};

const restoreWizardDraft = (
  model: Model,
  { draft }: Extract<Message, { readonly _tag: "RestoredDraft" }>,
): PageReturn<Model, Message> => ({
  model: model.draftReady
    ? model
    : {
        ...(draft ?? model),
        route: model.route,
        draftReady: true,
        submitting: false,
        interruptedWrite: draft?.submitting === true || draft?.interruptedWrite === true,
      },
});

const jumpToWizardStep = (
  model: Model,
  ctx: PageContext,
  { step }: Extract<Message, { readonly _tag: "ClickedStep" }>,
): PageReturn<Model, Message> => {
  if (model.submitting) return { model };
  const target = clampStep(step);
  if (target > model.step) {
    const err = validateStep(model, ctx);
    if (err !== null) return { model: { ...model, stepError: err } };
  }
  return { model: { ...model, step: target, stepError: null } };
};

const advanceWizard = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  if (model.submitting) return { model };
  const err = validateStep(model, ctx);
  if (err !== null) return { model: { ...model, stepError: err } };
  return { model: { ...model, step: clampStep(model.step + 1), stepError: null } };
};

const completeWorkspaceProvision = (
  model: Model,
  { seq, workspace }: Extract<Message, { readonly _tag: "CompletedProvision" }>,
): PageReturn<Model, Message> => {
  if (seq !== model.submitSeq || !model.submitting || model.provisioned) return { model };
  return {
    model: {
      ...model,
      submitting: false,
      interruptedWrite: false,
      provisioned: true,
    },
    outMessage: Intent_.reloadSession({
      _tag: "Path",
      path:
        model.importAfterSetup === true
          ? importHref(workspace.slug)
          : href({ _tag: "Dashboard", ws: workspace.slug }),
      replace: true,
    }),
  };
};

const updateImpl = (
  model: Model,
  message: Message,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const result = updateWizard(model, message, ctx);
  const key = draftKey(ctx);
  if (
    key === null ||
    result.model === model ||
    result.model.submitting ||
    message._tag === "RestoredDraft" ||
    (result.model.provisionRequestKey === null &&
      model.provisionRequestKey === null &&
      !result.model.provisioned)
  )
    return result;
  return {
    ...result,
    commands: [
      ...(result.commands ?? []),
      apiCommand(
        Message,
        "OnboardingSaveDraft",
        Effect.flatMap(LocalStore, (store) =>
          Effect.as(storeDraft(store.keyValue, key, result.model), Message.SavedDraft()),
        ),
      ),
    ],
  };
};

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (_model: Model, ctx: PageContext): string =>
  translator(ctx.locale).t("onboarding.wizard.title");

export const title: {
  (ctx: PageContext): (_model: Model) => string;
  (_model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const steps = [
    { num: 1, label: t.t("onboarding.wizard.step.entity") },
    { num: 2, label: t.t("onboarding.wizard.step.tax") },
    { num: 3, label: t.t("onboarding.wizard.step.bank") },
    { num: 4, label: t.t("onboarding.wizard.step.numbering") },
    { num: 5, label: local(ctx.locale, "stepPreview") },
  ] as const;

  const disableStepFields = editingLocked(model);

  const stepContent = (() => {
    switch (model.step) {
      case 1:
        return entityStep(model, ctx, send, t);

      case 2:
        return taxStep(model, send, t);

      case 3:
        return bankStep(model, ctx, send, t);

      case 4:
        return numberingStep(model, ctx, send, t);

      default:
        return previewStep(model, ctx, t);
    }
  })();

  return (
    <div
      class="mx-auto flex w-full max-w-4xl flex-col gap-5 px-5 pt-7 pb-16"
      data-slot="onboarding"
    >
      <PageHeader
        title={t.t("onboarding.wizard.title")}
        subtitle={t.t("onboarding.wizard.stepOf", { step: model.step, steps: 5 })}
      />
      <nav
        class="grid grid-cols-2 gap-2 @split:grid-cols-5"
        aria-label={t.t("onboarding.wizard.title")}
      >
        {Arr.map(steps, (s) => (
          <ActionButton
            look="step"
            aria-current={s.num === model.step ? "step" : undefined}
            disabled={model.submitting}
            onClick={send(Message.ClickedStep({ step: s.num }))}
          >
            <span class="inline-flex size-5 flex-none items-center justify-center rounded-badge border border-current text-xs">
              {String(s.num)}
            </span>
            <span>{s.label}</span>
          </ActionButton>
        ))}
      </nav>
      {model.stepError !== null && <Banner text={model.stepError} tone="error" />}
      {model.submitFailure !== null && (
        <Banner text={failureMessage(t, model.submitFailure)} tone="error" />
      )}
      <fieldset class="m-0 min-w-0 border-0 p-0" disabled={disableStepFields}>
        {stepContent}
      </fieldset>
      {wizardStepActions(model, ctx, send, t)}
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);

const entityStep = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
) => {
  const pasteAddress = (field: Format.AddressField) => (text: string) => {
    const next = Format.applyAddressPaste(
      {
        street: model.street,
        city: model.city,
        postalCode: model.postalCode,
        country: model.country,
      },
      field,
      text,
      { includeCountry: false },
    );
    return next === undefined
      ? undefined
      : send(
          Message.PastedAddress({
            street: next.street,
            city: next.city,
            postalCode: next.postalCode,
          }),
        );
  };
  const aresBusy = Remote.isPending(model.ares);
  const aresData = Remote.dataOf(model.ares);
  return (
    <Card>
      <CardTitle title={t.t("onboarding.wizard.step.entity")} />
      <div class={ui.stack}>
        <p class={ui.muted}>{t.t("onboarding.wizard.entity.intro")}</p>
        <TextField
          id="onb-ico"
          label={t.t("common.field.ico")}
          nativeLabel={true}
          value={model.ico}
          mono={true}
          placeholder="01234567"
          onInput={(value) => send(Message.ChangedField({ field: "ico", value }))}
          action={
            <Button
              label={
                aresBusy
                  ? t.t("onboarding.wizard.entity.lookingUp")
                  : t.t("onboarding.wizard.entity.lookup")
              }
              onClick={send(Message.ClickedLookupAres())}
              variant="secondary"
              icon={<Icon name="search" size={16} />}
              busy={aresBusy}
              disabled={aresBusy}
              testId="onboarding-ares-lookup"
            />
          }
        />
        {model.ares._tag === "Loaded" && (
          <Banner text={t.t("onboarding.wizard.entity.found")} tone="info" />
        )}
        {aresData?.terminatedOn !== null && aresData !== undefined && (
          <Banner
            text={local(ctx.locale, "dissolvedWarning", {
              date: Format.formatDate({ locale: ctx.locale, date: aresData.terminatedOn }),
            })}
            tone="error"
          />
        )}
        {model.ares._tag === "Failed" && (
          <Banner
            text={
              model.ares.failure.tag === "NotFound"
                ? t.t("onboarding.wizard.entity.notFound")
                : t.t("onboarding.wizard.entity.aresDown")
            }
            tone="error"
          />
        )}
        <div class={ui.grid}>
          <TextField
            id="onb-legal-name"
            label={t.t("onboarding.wizard.entity.legalName")}
            nativeLabel={true}
            value={model.legalName}
            required={true}
            onInput={(value) => send(Message.ChangedField({ field: "legalName", value }))}
          />
          <TextField
            id="onb-ws-name"
            label={t.t("onboarding.wizard.entity.workspaceName")}
            nativeLabel={true}
            value={model.workspaceName}
            onInput={(value) => send(Message.ChangedField({ field: "workspaceName", value }))}
          />
          <TextField
            id="onb-slug"
            label={t.t("onboarding.wizard.entity.slug")}
            nativeLabel={true}
            value={model.slug}
            mono={true}
            onInput={(value) => send(Message.ChangedField({ field: "slug", value }))}
          />
          <TextField
            id="onb-dic"
            label={t.t("common.field.dic")}
            nativeLabel={true}
            value={model.dic}
            mono={true}
            onInput={(value) => send(Message.ChangedField({ field: "dic", value }))}
          />
          <TextField
            id="onb-street"
            label={t.t("common.field.street")}
            nativeLabel={true}
            value={model.street}
            onInput={(value) => send(Message.ChangedField({ field: "street", value }))}
            onPaste={pasteAddress("street")}
          />
          <TextField
            id="onb-city"
            label={t.t("common.field.city")}
            nativeLabel={true}
            value={model.city}
            onInput={(value) => send(Message.ChangedField({ field: "city", value }))}
            onPaste={pasteAddress("city")}
          />
          <TextField
            id="onb-postal"
            label={t.t("common.field.postalCode")}
            nativeLabel={true}
            value={model.postalCode}
            mono={true}
            onInput={(value) => send(Message.ChangedField({ field: "postalCode", value }))}
            onPaste={pasteAddress("postalCode")}
          />
          <TextField
            id="onb-legal-form"
            label={local(ctx.locale, "legalForm")}
            nativeLabel={true}
            value={model.legalForm}
            hint={Format.legalFormHint(model.legalForm, ctx.locale)}
            onInput={(value) => send(Message.ChangedField({ field: "legalForm", value }))}
          />
          <TextField
            id="onb-register"
            label={t.t("onboarding.wizard.entity.registerEntry")}
            nativeLabel={true}
            hint={t.t("onboarding.wizard.entity.registerEntryHint")}
            value={model.registerEntry}
            onInput={(value) => send(Message.ChangedField({ field: "registerEntry", value }))}
          />
        </div>
      </div>
    </Card>
  );
};

const taxStep = (model: Model, send: Send<Message>, t: ReturnType<typeof translator>) => (
  <Card>
    <CardTitle title={t.t("onboarding.wizard.step.tax")} />
    <div class={ui.stack}>
      <p class={ui.muted}>{t.t("onboarding.wizard.tax.intro")}</p>
      <div class="grid grid-cols-[repeat(auto-fit,minmax(210px,1fr))] gap-3">
        {Arr.map(["non_vat_payer", "vat_payer", "identified_person"] as const, (regime) => (
          <ActionButton
            look="choiceCard"
            aria-pressed={String(model.taxRegime === regime ? "true" : "false")}
            onClick={send(Message.SelectedTaxRegime({ regime }))}
          >
            <strong>{t.translate(I18n.enumText({ name: "taxRegime", value: regime }))}</strong>
            <span class={ui.small}>{t.t(`enum.taxRegimeHint.${regime}`)}</span>
          </ActionButton>
        ))}
      </div>
      <div class={ui.grid}>
        {model.taxRegime !== "non_vat_payer" && (
          <TextField
            id="onb-tax-dic"
            label={t.t("common.field.dic")}
            value={model.dic}
            mono={true}
            placeholder="CZ01234567"
            onInput={(value) => send(Message.ChangedField({ field: "dic", value }))}
          />
        )}
      </div>
    </div>
  </Card>
);

const bankStep = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
) => (
  <Card>
    <CardTitle title={t.t("onboarding.wizard.step.bank")} />
    <div class={ui.stack}>
      <p class={ui.muted}>{t.t("onboarding.wizard.bank.intro")}</p>
      {Str.trim(model.iban) === "" && (
        <Banner text={t.t("onboarding.wizard.bank.noQrWarning")} tone="info" />
      )}
      <div class={ui.grid}>
        <TextField
          id="onb-cz-account"
          label={local(ctx.locale, "czechAccountLabel")}
          hint={local(ctx.locale, "czechAccountHint")}
          value={model.czechAccount}
          mono={true}
          onInput={(value) => send(Message.ChangedField({ field: "czechAccount", value }))}
        />
        <TextField
          id="onb-iban"
          label={t.t("common.field.iban")}
          value={model.iban}
          mono={true}
          placeholder="CZ65 0800 0000 1920 0014 5399"
          onInput={(value) => send(Message.ChangedField({ field: "iban", value }))}
        />
        <TextField
          id="onb-bic"
          label={t.t("common.field.bic")}
          value={model.bic}
          mono={true}
          placeholder="GIBACZPX"
          onInput={(value) => send(Message.ChangedField({ field: "bic", value }))}
        />
        <SelectField
          id="onb-bank-currency"
          label={t.t("common.field.currency")}
          value={model.bankCurrency}
          options={ISO_CURRENCY_OPTIONS}
          searchable={true}
          searchPlaceholder={t.t("common.action.search")}
          emptyText={t.t("common.state.noMatches")}
          onChange={(v) =>
            isIsoCurrencyCode(v) ? send(Message.SelectedBankCurrency({ currency: v })) : undefined
          }
        />
      </div>
      <span class={cn(ui.small, ui.muted)}>{t.t("onboarding.wizard.bank.optional")}</span>
    </div>
  </Card>
);

const numberingSeriesRow = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  { kind, pattern, start }: (typeof setupSeries)[number],
) => {
  const titleText = t.translate(I18n.enumText({ name: "documentKindPlural", value: kind }));
  const patternValue = model[pattern];
  const startValue = model[start];
  const trimmedPattern = Str.trim(patternValue);
  const issue = seriesValidationIssue(trimmedPattern, startValue);
  const startInvalid = !validStartNumber(startValue);
  const patternInvalid = !validPatternSyntax(trimmedPattern) || issue === "tooLong";
  const rowHeadingId = `onb-series-title-${kind}`;
  const rowPreviewId = `onb-series-preview-${kind}`;

  return (
    <div
      key={kind}
      class={cn(
        "grid grid-cols-[minmax(0,1fr)_minmax(112px,0.75fr)] items-end gap-x-3 gap-y-2.5 border-b border-outline-variant px-3 py-3.5 transition-colors duration-[var(--kb-motion-duration-micro)] ease-[var(--kb-motion-ease-standard)] [grid-template-areas:'kind_preview'_'pattern_start'] last:border-b-0 hover:bg-surface-container-low focus-within:bg-surface-container @ledger:grid-cols-[minmax(156px,1.15fr)_minmax(156px,1.15fr)_124px_minmax(156px,1fr)] @ledger:items-center @ledger:gap-3 @ledger:px-3.5 @ledger:py-3 @ledger:[grid-template-areas:none]",
        issue !== null &&
          "bg-[color-mix(in_srgb,var(--md-sys-color-error-container)_32%,var(--md-sys-color-surface-container-lowest))]",
      )}
      data-slot="series-row"
      {...{ role: "group", "aria-labelledby": rowHeadingId }}
      data-series-kind={kind}
    >
      <div class="min-w-0 self-center [grid-area:kind] @ledger:[grid-area:auto]">
        <span
          id={rowHeadingId}
          class="text-sm font-semibold text-on-surface"
          data-slot="series-row-title"
        >
          {titleText}
        </span>
      </div>
      {seriesPatternInput(send, t, kind, pattern, patternValue, patternInvalid, rowPreviewId)}
      {seriesStartInput(ctx, send, kind, start, startValue, startInvalid, rowPreviewId)}
      {seriesRowPreview(ctx, rowPreviewId, issue, trimmedPattern, startValue)}
    </div>
  );
};

const seriesPatternInput = (
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  kind: (typeof setupSeries)[number]["kind"],
  pattern: (typeof setupSeries)[number]["pattern"],
  patternValue: string,
  patternInvalid: boolean,
  rowPreviewId: string,
) => (
  <div class="flex min-w-0 flex-col gap-1 [grid-area:pattern] @ledger:[grid-area:auto]">
    <label
      class="text-xs font-medium text-on-surface-variant @ledger:sr-only"
      for={`onb-pattern-${kind}`}
    >
      {t.t("settings.numbering.pattern")}
    </label>
    <Input
      tone="mono"
      id={`onb-pattern-${kind}`}
      name={`onb-pattern-${kind}`}
      type="text"
      {...{ spellcheck: "false", autocomplete: "off" }}
      value={patternValue}
      onInput={({ value }) => send(Message.ChangedField({ field: pattern, value }))}
      aria-invalid={patternInvalid ? "true" : undefined}
      aria-describedby={patternInvalid ? rowPreviewId : undefined}
    />
  </div>
);

const seriesStartInput = (
  ctx: PageContext,
  send: Send<Message>,
  kind: (typeof setupSeries)[number]["kind"],
  start: (typeof setupSeries)[number]["start"],
  startValue: string,
  startInvalid: boolean,
  rowPreviewId: string,
) => (
  <div class="flex min-w-0 flex-col gap-1 [grid-area:start] @ledger:[grid-area:auto]">
    <label
      class="text-xs font-medium text-on-surface-variant @ledger:sr-only"
      for={`onb-start-${kind}`}
    >
      {local(ctx.locale, "startNumber")}
    </label>
    <Input
      tone="monoNum"
      id={`onb-start-${kind}`}
      name={`onb-start-${kind}`}
      type="number"
      {...{ inputmode: "numeric", min: "1", step: "1" }}
      value={startValue}
      onInput={({ value }) => send(Message.ChangedField({ field: start, value }))}
      aria-invalid={startInvalid ? "true" : undefined}
      aria-describedby={startInvalid ? rowPreviewId : undefined}
    />
  </div>
);

const seriesIssueCopy = {
  start: "invalidStart",
  tooLong: "patternTooLong",
  pattern: "invalidPattern",
} as const;

const seriesRowPreview = (
  ctx: PageContext,
  rowPreviewId: string,
  issue: SeriesValidationIssue,
  pattern: string,
  start: string,
) => (
  <div
    id={rowPreviewId}
    class="flex min-w-0 flex-col items-end justify-center gap-0.5 self-center text-right [grid-area:preview] @ledger:[grid-area:auto]"
    data-slot="series-row-preview"
    aria-live="polite"
  >
    {seriesPreviewContent(ctx, issue, pattern, start)}
  </div>
);

const seriesPreviewContent = (
  ctx: PageContext,
  issue: SeriesValidationIssue,
  pattern: string,
  start: string,
) => {
  if (issue !== null) {
    return [
      <span class="text-xs leading-4 text-error" data-slot="series-row-error" role="alert">
        {local(ctx.locale, seriesIssueCopy[issue])}
      </span>,
    ];
  }
  const parsed = Numbering.parsePattern(pattern);
  if (Result.isFailure(parsed)) return [];
  const counter = Number(start);
  const date = IsoDate.make(ctx.today);
  return [
    <span class={cn("max-w-full truncate font-medium text-on-surface", ui.mono)}>
      {Numbering.format(parsed.success, date, counter)}
    </span>,
    <span class={cn("max-w-full truncate", ui.small, ui.mono, ui.muted)}>
      {Numbering.format(parsed.success, date, counter + 1)}
    </span>,
  ];
};

const numberingStep = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
) => {
  const series = eligibleSeries(model.taxRegime);
  return (
    <Card padding="responsive" class="gap-5">
      <div class="flex flex-col gap-1">
        <CardTitle title={local(ctx.locale, "step4Title")} />
        <p class={ui.muted}>{t.t("onboarding.wizard.numbering.intro")}</p>
      </div>
      <div class="flex flex-col gap-5">
        <section class="flex flex-col gap-3" aria-labelledby="onb-series-heading">
          <div class="flex flex-col gap-0.5">
            <h3 id="onb-series-heading">{t.t("settings.numbering.title")}</h3>
            <p class={cn(ui.small, ui.muted)}>{t.t("settings.numbering.patternHint")}</p>
          </div>
          <div
            class="overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest"
            data-slot="series-ledger"
          >
            {[
              <div
                class="hidden items-center gap-3 border-b border-outline-variant bg-surface-container-low px-3.5 py-2.5 text-xs font-medium text-on-surface-variant @ledger:grid @ledger:grid-cols-[minmax(156px,1.15fr)_minmax(156px,1.15fr)_124px_minmax(156px,1fr)]"
                aria-hidden="true"
              >
                <span>{local(ctx.locale, "documentType")}</span>
                <span>{t.t("settings.numbering.pattern")}</span>
                <span>{local(ctx.locale, "startNumber")}</span>
                <span class="text-right">{local(ctx.locale, "firstNumbers")}</span>
              </div>,
              ...Arr.map(series, (entry) => numberingSeriesRow(model, ctx, send, t, entry)),
            ]}
          </div>
        </section>
        <Separator />
        <section class="flex flex-col gap-3" aria-labelledby="onb-defaults-heading">
          <div class="flex flex-col gap-0.5">
            <h3 id="onb-defaults-heading">{t.t("settings.documentDefaults.title")}</h3>
            <p class={cn(ui.small, ui.muted)}>{local(ctx.locale, "defaultsIntro")}</p>
          </div>
          <div class="grid grid-cols-1 gap-4 @xl:grid-cols-2" data-slot="onboarding-defaults">
            <SelectField
              id="onb-def-currency"
              label={local(ctx.locale, "defaultCurrency")}
              value={model.defaultCurrency}
              options={ISO_CURRENCY_OPTIONS}
              searchable={true}
              searchPlaceholder={t.t("common.action.search")}
              emptyText={t.t("common.state.noMatches")}
              onChange={(v) =>
                isIsoCurrencyCode(v)
                  ? send(Message.SelectedDefaultCurrency({ currency: v }))
                  : undefined
              }
            />
            <SelectField
              id="onb-def-lang"
              label={local(ctx.locale, "defaultLanguage")}
              value={model.defaultLanguage}
              options={localeOptions}
              onChange={(v) =>
                I18n.isLocale(v)
                  ? send(Message.SelectedDefaultLanguage({ language: v }))
                  : undefined
              }
            />
          </div>
        </section>
      </div>
    </Card>
  );
};

const sampleInvoiceNumber = (model: Model, today: string): string => {
  const trimmedPattern = Str.trim(model.invoicePattern);
  const pattern = trimmedPattern === "" ? "YYYY-NNNN" : trimmedPattern;
  const previewNumber = Numbering.preview(
    pattern,
    Number(model.invoiceStart) || 1,
    IsoDate.make(today),
    1,
  );
  if (Result.isSuccess(previewNumber)) return previewNumber.success[0] ?? "2026-0001";
  return trimmedPattern === "" ? "2026-0001" : trimmedPattern;
};

const previewStep = (model: Model, ctx: PageContext, t: ReturnType<typeof translator>) => {
  const sampleNumber = sampleInvoiceNumber(model, ctx.today);
  const hasIban = model.iban !== "";
  const isVat = model.taxRegime === "vat_payer";
  const net = Format.moneyDisplay(ctx.locale, {
    amount: "10000.00",
    currency: model.defaultCurrency,
  });
  const total = Format.moneyDisplay(ctx.locale, {
    amount: isVat ? "12100.00" : "10000.00",
    currency: model.defaultCurrency,
  });
  return (
    <Card>
      <CardTitle title={local(ctx.locale, "previewHeading")} />
      <div class={ui.stack}>
        <p class={ui.muted}>{local(ctx.locale, "previewIntro")}</p>
        <div class="flex flex-col gap-3.5 rounded-panel border border-outline-variant bg-surface-container-lowest p-5 text-xs">
          <div class="flex justify-between gap-3 border-b border-outline-variant pb-2.5">
            <div class="flex flex-col gap-0.5">
              <strong>{model.legalName || "—"}</strong>
              {model.ico !== "" && (
                <span class={cn(ui.small, ui.muted)}>
                  {`IČO ${model.ico}${model.dic !== "" ? ` · DIČ ${model.dic}` : ""}`}
                </span>
              )}
              {(model.street !== "" || model.city !== "") && (
                <span class={cn(ui.small, ui.muted)}>
                  {Arr.join(
                    Arr.filter([model.street, model.postalCode, model.city], Boolean),
                    ", ",
                  )}
                </span>
              )}
            </div>
            <div class="flex flex-col items-end gap-1">
              <Mono value={sampleNumber} />
              <Badge
                label={t.translate(I18n.enumText({ name: "taxRegime", value: model.taxRegime }))}
                tone={isVat ? "proforma" : "outline"}
              />
            </div>
          </div>
          <Dl
            rows={[
              [t.t("common.field.name"), local(ctx.locale, "sampleCustomer")],
              [t.t("common.field.description"), local(ctx.locale, "sampleLine")],
              [t.t("common.field.subtotal"), <Amount value={net.text} />],
              ...(isVat ? [[t.t("common.field.vat"), "21 %"] as const] : []),
              [t.t("common.field.total"), <Amount value={total.text} />],
              [
                t.t("common.field.iban"),
                hasIban ? (
                  <Mono value={model.iban} />
                ) : (
                  <span class={ui.muted}>{local(ctx.locale, "qrMissing")}</span>
                ),
              ],
            ]}
          />
          <div class={ui.row}>
            <Badge
              label={hasIban ? local(ctx.locale, "qrIncluded") : local(ctx.locale, "qrMissing")}
              tone={hasIban ? "paid" : "draft"}
            />
          </div>
        </div>
        <span class={ui.footnote}>{t.t("onboarding.wizard.nothingSaved")}</span>
      </div>
    </Card>
  );
};

const wizardStepActions = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
) => (
  <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
    {model.step > 1 ? (
      <Button
        label={t.t("common.action.back")}
        onClick={send(Message.ClickedBack())}
        variant="secondary"
        disabled={model.submitting}
      />
    ) : (
      <span />
    )}
    <div class={ui.row}>
      {model.step === 3 && (
        <Button
          label={t.t("common.action.skip")}
          onClick={send(Message.ClickedNext())}
          variant="ghost"
        />
      )}
      {model.step === 5 && (
        <Button
          label={local(ctx.locale, "createAndImport")}
          onClick={send(Message.ClickedCreateAndImport())}
          disabled={model.submitting}
        />
      )}
      {model.step < 5 ? (
        <Button
          label={t.t("common.action.next")}
          onClick={send(Message.ClickedNext())}
          variant="primary"
          testId="onboarding-next"
        />
      ) : (
        <Button
          label={
            model.submitting ? t.t("onboarding.wizard.creating") : t.t("onboarding.wizard.submit")
          }
          onClick={send(Message.ClickedCreateWorkspace())}
          variant="primary"
          busy={model.submitting}
          disabled={model.submitting}
          testId="onboarding-submit"
        />
      )}
    </div>
  </div>
);
