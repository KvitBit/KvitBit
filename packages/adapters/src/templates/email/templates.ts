/**
 * Copy and structure of the transactional emails E01-E08 (docs/design/user-flows.md, "Emails";
 * approved mockup screen 25). Each builder maps typed input to the shared content model.
 */
import {
  type DocumentKind,
  defaultDocumentEmailMessage,
  defaultReminderEmailMessage,
  emailGreeting,
  type IsoDate,
  type Locale,
  type Localized,
  type Money,
  type Role,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Str from "effect/String";
import { formatDate, formatDays, formatDuration, formatFileSize, formatMoney } from "./format";
import { type Block, type Brand, type EmailContent, type Inline, kvitbitBrand } from "./layout";

// Inputs -------------------------------------------------------------------------------------

/** Workspace branding colour pair (`primary` / `onPrimary`), `#RRGGBB`. Invalid values fall back to brand ink. */
export interface EmailAccent {
  readonly color: string;
  readonly onColor: string;
}

/** The Workspace (Issuing Entity) a workspace email is sent for. */
export interface EmailWorkspace {
  /** Issuing Entity name, e.g. "Ateliér Kalný s.r.o.". */
  readonly name: string;
  readonly accent?: EmailAccent;
}

/** Statutory footer of recipient-facing document emails. */
export interface EmailIssuerFooter {
  /** One-line address, e.g. "Křižíkova 185/35, Praha 8". */
  readonly address?: string;
  /** IČO. */
  readonly companyId?: string;
  readonly replyTo?: string;
}

/** E01 Verify your email (flow 1.2). */
export interface E01Verify {
  readonly id: "E01";
  readonly variant: "verify";
  readonly url: string;
  readonly validForMinutes: number;
}

/** E01 variant sent when the address already has an account (no enumeration in the UI). */
export interface E01AlreadyRegistered {
  readonly id: "E01";
  readonly variant: "already_registered";
  /** Login page. */
  readonly url: string;
}

/** E02 Magic link (flow 1.4). */
export interface E02MagicLink {
  readonly id: "E02";
  readonly email: string;
  readonly url: string;
  readonly validForMinutes: number;
  /** Where the request came from, e.g. "Praha, CZ (Chrome · Linux)". */
  readonly requestedFrom?: string;
}

/** E03 Password reset (flow 1.6). */
export interface E03PasswordReset {
  readonly id: "E03";
  readonly email: string;
  readonly url: string;
  readonly validForMinutes: number;
  /** Passkey-only accounts: the email also offers a magic link login. */
  readonly magicLinkUrl?: string;
}

/** E04 Workspace invitation (flow 2.4). */
export interface E04Invitation {
  readonly id: "E04";
  readonly workspace: EmailWorkspace;
  readonly inviterName: string;
  readonly inviteeEmail: string;
  /** Invitations grant admin, member or accountant; ownership moves only by transfer. */
  readonly role: Exclude<Role, "owner">;
  readonly url: string;
  readonly validForDays: number;
  readonly expiresOn: IsoDate;
}

/** E05 Document delivery (flows 3.3, 4.4). */
export interface E05DocumentDelivery {
  readonly id: "E05";
  readonly workspace: EmailWorkspace;
  readonly documentKind: DocumentKind;
  readonly documentNumber: string;
  /** Amount due (Invoice, Proforma), amount received (Payment Tax Document), or credited amount. */
  readonly amount: Money;
  readonly dueDate?: IsoDate;
  readonly variableSymbol?: string | undefined;
  readonly bankAccount?: string;
  /** Public Share Link when available to the sender. */
  readonly shareUrl?: string | undefined;
  /** Format of the document's payment QR (`DocumentView.paymentQr.format`); absent when it has none. */
  readonly paymentQr?: "spayd" | "epc" | undefined;
  readonly attachment?: { readonly filename: string; readonly sizeBytes: number };
  /** Workspace email text for this kind and language (flow 10.6), placeholders already resolved. */
  readonly subject?: string;
  readonly message?: string | undefined;
  readonly footer: EmailIssuerFooter;
}

/** E06 Overdue reminder (flows 7.3, 7.4). */
export interface E06OverdueReminder {
  readonly id: "E06";
  readonly workspace: EmailWorkspace;
  readonly documentKind: "invoice" | "proforma";
  readonly documentNumber: string;
  readonly amountDue: Money;
  readonly dueDate: IsoDate;
  readonly daysOverdue: number;
  readonly variableSymbol?: string | undefined;
  readonly shareUrl?: string | undefined;
  /** Format of the document's payment QR; absent when it has none. */
  readonly paymentQr?: "spayd" | "epc" | undefined;
  /** Workspace reminder text (flow 7.5), placeholders already resolved. */
  readonly subject?: string;
  readonly message?: string | undefined;
  readonly footer: Pick<EmailIssuerFooter, "replyTo">;
}

/** E07 Confirm email change, sent to the new address (flow 1.8). */
export interface E07ConfirmNew {
  readonly id: "E07";
  readonly variant: "confirm_new";
  readonly oldEmail: string;
  readonly newEmail: string;
  readonly url: string;
  readonly validForMinutes: number;
}

/** E07 notice to the old address. */
export interface E07NoticeOld {
  readonly id: "E07";
  readonly variant: "notice_old";
  readonly newEmail: string;
  /** Account security settings. */
  readonly url: string;
}

/** E08 Needs attention: a Recurring Schedule run could not issue (flow 4.4), to owners and admins. */
export interface E08NeedsAttention {
  readonly id: "E08";
  readonly workspaceName: string;
  readonly scheduleName: string;
  readonly occurrenceDate: IsoDate;
  /** Why the run fell back to a Draft, already in the email's language. */
  readonly reason: string;
  readonly url: string;
}

/**
 * E09 Security notice after an account change (ADR-0009): mandatory, sent to `auth.user.email`
 * whatever the user's preferences.
 */
export interface E09SecurityNotice {
  readonly id: "E09";
  readonly variant: "password_changed" | "passkey_added" | "account_deleted";
  readonly email: string;
  /** Account security settings; absent once the account is deleted. */
  readonly url?: string | undefined;
}

export type EmailTemplate =
  | E01Verify
  | E01AlreadyRegistered
  | E02MagicLink
  | E03PasswordReset
  | E04Invitation
  | E05DocumentDelivery
  | E06OverdueReminder
  | E07ConfirmNew
  | E07NoticeOld
  | E08NeedsAttention
  | E09SecurityNotice;

export type EmailTemplateId = EmailTemplate["id"];

// Helpers ------------------------------------------------------------------------------------

const HEX = /^#[0-9A-Fa-f]{6}$/;
const WHITESPACE = /\s+/;
const STARTS_WITH_LETTER = /^\p{L}/u;
const BLANK_LINES = /\n{2,}/;

/** Up to two initials from the name's words, skipping legal suffixes such as "s.r.o.". */
const initialsOf = (name: string, locale: Locale): string => {
  // Array.from splits by code point, so astral letters (𠮷) stay whole.
  const first = (word: string): string | undefined => Arr.fromIterable(word)[0];
  const uppercase = Str.toLocaleUpperCase(locale);
  const initials = Fn.pipe(
    Str.split(name, WHITESPACE),
    Arr.filter((word) => STARTS_WITH_LETTER.test(word) && !Str.includes(".")(word)),
    Arr.take(2),
    Arr.map((word) => uppercase(first(word) ?? "")),
    Arr.join(""),
  );
  return initials.length > 0 ? initials : uppercase(first(Str.trim(name)) ?? "K");
};

const workspaceBrand = (ws: EmailWorkspace, locale: Locale): Brand => {
  const accent = ws.accent;
  const valid = accent !== undefined && HEX.test(accent.color) && HEX.test(accent.onColor);
  return {
    name: ws.name,
    initials: initialsOf(ws.name, locale),
    accent: valid ? accent.color : kvitbitBrand.accent,
    onAccent: valid ? accent.onColor : kvitbitBrand.onAccent,
  };
};

/** A caller override that is empty or whitespace counts as absent. */
const nonBlank = (value: string | undefined): string | undefined =>
  value === undefined || Str.trim(value).length === 0 ? undefined : value;

const p = (...parts: ReadonlyArray<Inline>): Block => ({ _tag: "Paragraph", parts });
const muted = (...parts: ReadonlyArray<Inline>): Block => ({ _tag: "Muted", parts });
const h = (text: string): Block => ({ _tag: "Heading", text });
const button = (label: string, url: string): Block => ({ _tag: "Button", label, url });
const mono = (text: string): Inline => ({ mono: text });
const strong = (text: string): Inline => ({ strong: text });
const br: Inline = { br: true };

/** A custom Workspace message as paragraphs separated by blank lines. */
const messageBlocks = (message: string): ReadonlyArray<Block> =>
  Fn.pipe(
    message,
    Str.replace(/\r\n?/g, "\n"),
    Str.split(BLANK_LINES),
    Arr.map(Str.trim),
    Arr.filter((part) => part.length > 0),
    Arr.map((part) => p(part)),
  );

/** Text placed before and after an inline value (an email address or a strong name). */
type Around = readonly [before: string, after: string];

interface CommonCopy {
  readonly sentBy: string;
  readonly accountSecurity: string;
  readonly securityAlert: string;
  readonly reviewSecurity: string;
  readonly ifNotYouSecure: string;
  readonly companyId: string;
  readonly dueDate: string;
  readonly variableSymbol: string;
  readonly bankAccount: string;
}

const COMMON: Localized<CommonCopy> = {
  cs: {
    sentBy: "Odesláno službou Kvitbit",
    accountSecurity: "Zabezpečení účtu",
    securityAlert: "Bezpečnostní upozornění",
    reviewSecurity: "Zkontrolovat zabezpečení účtu",
    ifNotYouSecure: "Pokud jste to nebyli vy, zabezpečte účet.",
    companyId: "IČO",
    dueDate: "Datum splatnosti",
    variableSymbol: "Variabilní symbol",
    bankAccount: "Bankovní účet",
  },
  en: {
    sentBy: "Sent by Kvitbit",
    accountSecurity: "Account security",
    securityAlert: "Security alert",
    reviewSecurity: "Review account security",
    ifNotYouSecure: "If this wasn't you, secure your account.",
    companyId: "ID",
    dueDate: "Due date",
    variableSymbol: "Variable symbol",
    bankAccount: "Bank account",
  },
  pl: {
    sentBy: "Wysłano przez Kvitbit",
    accountSecurity: "Bezpieczeństwo konta",
    securityAlert: "Alert bezpieczeństwa",
    reviewSecurity: "Sprawdź zabezpieczenia konta",
    ifNotYouSecure: "Jeśli to nie byli Państwo, prosimy zabezpieczyć konto.",
    companyId: "IČO",
    dueDate: "Termin płatności",
    variableSymbol: "Symbol zmienny",
    bankAccount: "Rachunek bankowy",
  },
  sk: {
    sentBy: "Odoslané službou Kvitbit",
    accountSecurity: "Zabezpečenie účtu",
    securityAlert: "Bezpečnostné upozornenie",
    reviewSecurity: "Skontrolovať zabezpečenie účtu",
    ifNotYouSecure: "Ak ste to neboli vy, zabezpečte si účet.",
    companyId: "IČO",
    dueDate: "Dátum splatnosti",
    variableSymbol: "Variabilný symbol",
    bankAccount: "Bankový účet",
  },
  uk: {
    sentBy: "Надіслано через Kvitbit",
    accountSecurity: "Безпека облікового запису",
    securityAlert: "Сповіщення безпеки",
    reviewSecurity: "Перевірити безпеку облікового запису",
    ifNotYouSecure: "Якщо це були не Ви, захистіть свій обліковий запис.",
    companyId: "IČO",
    dueDate: "Термін оплати",
    variableSymbol: "Варіабельний символ",
    bankAccount: "Банківський рахунок",
  },
  vi: {
    sentBy: "Được gửi bởi Kvitbit",
    accountSecurity: "Bảo mật tài khoản",
    securityAlert: "Cảnh báo bảo mật",
    reviewSecurity: "Kiểm tra bảo mật tài khoản",
    ifNotYouSecure: "Nếu không phải Quý khách thực hiện, vui lòng bảo vệ tài khoản.",
    companyId: "IČO",
    dueDate: "Hạn thanh toán",
    variableSymbol: "Ký hiệu biến số",
    bankAccount: "Tài khoản ngân hàng",
  },
};

const issuerFooter = (
  locale: Locale,
  ws: EmailWorkspace,
  footer: EmailIssuerFooter,
): ReadonlyArray<string> => [
  ws.name,
  ...(footer.address === undefined ? [] : [footer.address]),
  ...(footer.companyId === undefined ? [] : [`${COMMON[locale].companyId} ${footer.companyId}`]),
  ...(footer.replyTo === undefined ? [] : [`Reply-To: ${footer.replyTo}`]),
];

interface KindCopy {
  /** Title case name: "Faktura" (matches the core delivery titles). */
  readonly name: string;
  /** Accusative in cs, pl, sk, uk ("zasíláme fakturu"); lower case noun in en, vi ("view invoice"). */
  readonly object: string;
  /** Genitive in cs, pl, sk, uk ("úhradu faktury"); lower case noun in en, vi. */
  readonly of: string;
  readonly amountLabel: string;
}

const PAYABLE: Readonly<Record<DocumentKind, boolean>> = {
  invoice: true,
  proforma: true,
  payment_tax_document: false,
  credit_note: false,
};

const KIND_COPY: Localized<Readonly<Record<DocumentKind, KindCopy>>> = {
  cs: {
    invoice: {
      name: "Faktura",
      object: "fakturu",
      of: "faktury",
      amountLabel: "Částka k úhradě",
    },
    proforma: {
      name: "Zálohová faktura",
      object: "zálohovou fakturu",
      of: "zálohové faktury",
      amountLabel: "Částka k úhradě",
    },
    payment_tax_document: {
      name: "Daňový doklad k přijaté platbě",
      object: "daňový doklad k přijaté platbě",
      of: "daňového dokladu",
      amountLabel: "Přijatá platba",
    },
    credit_note: {
      name: "Opravný daňový doklad",
      object: "opravný daňový doklad",
      of: "opravného daňového dokladu",
      amountLabel: "Částka opravy",
    },
  },
  en: {
    invoice: { name: "Invoice", object: "invoice", of: "invoice", amountLabel: "Total due" },
    proforma: {
      name: "Proforma invoice",
      object: "proforma invoice",
      of: "proforma invoice",
      amountLabel: "Total due",
    },
    payment_tax_document: {
      name: "Tax document for received payment",
      object: "tax document",
      of: "tax document",
      amountLabel: "Payment received",
    },
    credit_note: {
      name: "Credit note",
      object: "credit note",
      of: "credit note",
      amountLabel: "Credit amount",
    },
  },
  pl: {
    invoice: {
      name: "Faktura",
      object: "fakturę",
      of: "faktury",
      amountLabel: "Kwota do zapłaty",
    },
    proforma: {
      name: "Faktura proforma",
      object: "fakturę proforma",
      of: "faktury proforma",
      amountLabel: "Kwota do zapłaty",
    },
    payment_tax_document: {
      name: "Faktura zaliczkowa",
      object: "fakturę zaliczkową",
      of: "faktury zaliczkowej",
      amountLabel: "Otrzymana płatność",
    },
    credit_note: {
      name: "Faktura korygująca",
      object: "fakturę korygującą",
      of: "faktury korygującej",
      amountLabel: "Kwota korekty",
    },
  },
  sk: {
    invoice: {
      name: "Faktúra",
      object: "faktúru",
      of: "faktúry",
      amountLabel: "Suma na úhradu",
    },
    proforma: {
      name: "Zálohová faktúra",
      object: "zálohovú faktúru",
      of: "zálohovej faktúry",
      amountLabel: "Suma na úhradu",
    },
    payment_tax_document: {
      name: "Daňový doklad k prijatej platbe",
      object: "daňový doklad k prijatej platbe",
      of: "daňového dokladu",
      amountLabel: "Prijatá platba",
    },
    credit_note: {
      name: "Opravný daňový doklad",
      object: "opravný daňový doklad",
      of: "opravného daňového dokladu",
      amountLabel: "Suma opravy",
    },
  },
  uk: {
    invoice: {
      name: "Рахунок-фактура",
      object: "рахунок",
      of: "рахунку",
      amountLabel: "Сума до сплати",
    },
    proforma: {
      name: "Рахунок-проформа",
      object: "рахунок-проформу",
      of: "рахунку-проформи",
      amountLabel: "Сума до сплати",
    },
    payment_tax_document: {
      name: "Податковий документ до отриманого платежу",
      object: "податковий документ до отриманого платежу",
      of: "податкового документа",
      amountLabel: "Отриманий платіж",
    },
    credit_note: {
      name: "Коригувальний податковий документ",
      object: "коригувальний податковий документ",
      of: "коригувального податкового документа",
      amountLabel: "Сума коригування",
    },
  },
  vi: {
    invoice: {
      name: "Hóa đơn",
      object: "hóa đơn",
      of: "hóa đơn",
      amountLabel: "Số tiền cần thanh toán",
    },
    proforma: {
      name: "Hóa đơn chiếu lệ",
      object: "hóa đơn chiếu lệ",
      of: "hóa đơn chiếu lệ",
      amountLabel: "Số tiền cần thanh toán",
    },
    payment_tax_document: {
      name: "Chứng từ thuế cho khoản thanh toán đã nhận",
      object: "chứng từ thuế",
      of: "chứng từ thuế",
      amountLabel: "Số tiền đã nhận",
    },
    credit_note: {
      name: "Hóa đơn điều chỉnh",
      object: "hóa đơn điều chỉnh",
      of: "hóa đơn điều chỉnh",
      amountLabel: "Số tiền điều chỉnh",
    },
  },
};

interface RoleCopy {
  readonly label: string;
  readonly scope: string;
}

const ROLE_COPY: Localized<Readonly<Record<Role, RoleCopy>>> = {
  cs: {
    owner: { label: "Vlastník", scope: "plná správa prostoru, týmu a nastavení" },
    admin: { label: "Administrátor", scope: "správa dokladů, týmu a nastavení" },
    member: { label: "Člen", scope: "vystavování dokladů, náklady, kontakty" },
    accountant: { label: "Účetní", scope: "pouze čtení a stahování" },
  },
  en: {
    owner: { label: "Owner", scope: "full control of the workspace, team and settings" },
    admin: { label: "Admin", scope: "manage documents, team and settings" },
    member: { label: "Member", scope: "issue documents, track expenses, manage contacts" },
    accountant: { label: "Accountant", scope: "read-only access and downloads" },
  },
  pl: {
    owner: {
      label: "Właściciel",
      scope: "pełne zarządzanie przestrzenią, zespołem i ustawieniami",
    },
    admin: { label: "Administrator", scope: "zarządzanie dokumentami, zespołem i ustawieniami" },
    member: { label: "Członek", scope: "wystawianie dokumentów, wydatki, kontakty" },
    accountant: { label: "Księgowy", scope: "tylko odczyt i pobieranie" },
  },
  sk: {
    owner: { label: "Vlastník", scope: "plná správa priestoru, tímu a nastavení" },
    admin: { label: "Administrátor", scope: "správa dokladov, tímu a nastavení" },
    member: { label: "Člen", scope: "vystavovanie dokladov, náklady, kontakty" },
    accountant: { label: "Účtovník", scope: "iba čítanie a sťahovanie" },
  },
  uk: {
    owner: { label: "Власник", scope: "повне керування простором, командою та налаштуваннями" },
    admin: { label: "Адміністратор", scope: "керування документами, командою та налаштуваннями" },
    member: { label: "Учасник", scope: "виставлення документів, витрати, контакти" },
    accountant: { label: "Бухгалтер", scope: "лише перегляд і завантаження" },
  },
  vi: {
    owner: {
      label: "Chủ sở hữu",
      scope: "toàn quyền quản lý không gian làm việc, nhóm và cài đặt",
    },
    admin: { label: "Quản trị viên", scope: "quản lý chứng từ, nhóm và cài đặt" },
    member: { label: "Thành viên", scope: "lập chứng từ, theo dõi chi phí, quản lý liên hệ" },
    accountant: { label: "Kế toán", scope: "chỉ xem và tải xuống" },
  },
};

/** en puts an article before the role ("as an Admin"). */
const EN_ARTICLE: Readonly<Record<Role, string>> = {
  owner: "an",
  admin: "an",
  member: "a",
  accountant: "an",
};

// Builders -----------------------------------------------------------------------------------

interface VerifyCopy {
  readonly subject: string;
  readonly preheader: string;
  readonly heading: string;
  /** After the greeting, around the product name: "děkujeme za registraci v **Kvitbitu**." */
  readonly thanks: readonly [before: string, brand: string, after: string];
  readonly button: string;
  readonly note: (validFor: string) => string;
}

const VERIFY: Localized<VerifyCopy> = {
  cs: {
    subject: "Potvrďte svou e-mailovou adresu — Kvitbit",
    preheader: "Dokončete registraci v Kvitbitu.",
    heading: "Potvrďte svůj e-mail",
    thanks: [
      "děkujeme za registraci v ",
      "Kvitbitu",
      ". Pro aktivaci účtu klikněte na tlačítko níže:",
    ],
    button: "Ověřit e-mailovou adresu",
    note: (v) =>
      `Odkaz platí ${v}. Pokud jste účet nezakládali, tento e-mail můžete bezpečně smazat.`,
  },
  en: {
    subject: "Verify your email address — Kvitbit",
    preheader: "Finish signing up for Kvitbit.",
    heading: "Confirm your email",
    thanks: ["thanks for signing up for ", "Kvitbit", ". Click below to activate your account:"],
    button: "Verify email address",
    note: (v) =>
      `This link expires in ${v}. If you didn't request an account, you can safely ignore this email.`,
  },
  pl: {
    subject: "Potwierdzenie adresu e-mail — Kvitbit",
    preheader: "Ostatni krok rejestracji w Kvitbit.",
    heading: "Potwierdzenie adresu e-mail",
    thanks: [
      "dziękujemy za rejestrację w ",
      "Kvitbit",
      ". Aby aktywować konto, prosimy kliknąć przycisk poniżej:",
    ],
    button: "Potwierdź adres e-mail",
    note: (v) =>
      `Link jest ważny przez ${v}. Jeśli nie zakładali Państwo konta, można bezpiecznie usunąć tę wiadomość.`,
  },
  sk: {
    subject: "Potvrďte svoju e-mailovú adresu — Kvitbit",
    preheader: "Dokončite registráciu v Kvitbite.",
    heading: "Potvrďte svoj e-mail",
    thanks: [
      "ďakujeme za registráciu v ",
      "Kvitbite",
      ". Na aktiváciu účtu kliknite na tlačidlo nižšie:",
    ],
    button: "Overiť e-mailovú adresu",
    note: (v) =>
      `Odkaz platí ${v}. Ak ste si účet nezakladali, tento e-mail môžete pokojne vymazať.`,
  },
  uk: {
    subject: "Підтвердьте свою електронну адресу — Kvitbit",
    preheader: "Завершіть реєстрацію в Kvitbit.",
    heading: "Підтвердьте електронну адресу",
    thanks: [
      "дякуємо за реєстрацію в ",
      "Kvitbit",
      ". Щоб активувати обліковий запис, натисніть кнопку нижче:",
    ],
    button: "Підтвердити електронну адресу",
    note: (v) =>
      `Посилання дійсне ${v}. Якщо Ви не створювали обліковий запис, просто видаліть цей лист.`,
  },
  vi: {
    subject: "Xác nhận địa chỉ email — Kvitbit",
    preheader: "Hoàn tất đăng ký Kvitbit.",
    heading: "Xác nhận email của Quý khách",
    thanks: [
      "cảm ơn Quý khách đã đăng ký ",
      "Kvitbit",
      ". Vui lòng nhấn nút bên dưới để kích hoạt tài khoản:",
    ],
    button: "Xác nhận địa chỉ email",
    note: (v) =>
      `Liên kết có hiệu lực trong ${v}. Nếu Quý khách không tạo tài khoản, vui lòng bỏ qua email này.`,
  },
};

interface AlreadyRegisteredCopy {
  readonly subject: string;
  readonly preheader: string;
  readonly heading: string;
  readonly body: string;
  readonly button: string;
  readonly note: string;
  readonly footer: string;
}

const ALREADY_REGISTERED: Localized<AlreadyRegisteredCopy> = {
  cs: {
    subject: "Pokus o registraci v Kvitbitu",
    preheader: "Váš účet zůstal beze změny.",
    heading: "Účet s tímto e-mailem už existuje",
    body: "Někdo se pokusil založit nový účet Kvitbit na vaši e-mailovou adresu. Váš stávající účet zůstal beze změny.",
    button: "Přihlásit se do účtu",
    note: "Zapomněli jste heslo? Na přihlašovací stránce můžete požádat o jednorázový odkaz nebo obnovení hesla.",
    footer: "Ochrana soukromí při registraci",
  },
  en: {
    subject: "Sign-up attempt on Kvitbit",
    preheader: "Nothing was changed on your account.",
    heading: "An account already exists",
    body: "Someone tried to register a new Kvitbit account using your email address. Nothing was changed on your existing account.",
    button: "Sign in to your account",
    note: "Forgot your password? Use a sign-in link or password reset from the sign-in screen.",
    footer: "Sign-up privacy notice",
  },
  pl: {
    subject: "Próba rejestracji w Kvitbit",
    preheader: "Państwa konto pozostało bez zmian.",
    heading: "Konto z tym adresem e-mail już istnieje",
    body: "Ktoś próbował założyć nowe konto Kvitbit przy użyciu Państwa adresu e-mail. Istniejące konto pozostało bez zmian.",
    button: "Zaloguj się do konta",
    note: "Nie pamiętają Państwo hasła? Na stronie logowania można poprosić o jednorazowy link lub zresetować hasło.",
    footer: "Ochrona prywatności przy rejestracji",
  },
  sk: {
    subject: "Pokus o registráciu v Kvitbite",
    preheader: "Váš účet zostal bez zmeny.",
    heading: "Účet s týmto e-mailom už existuje",
    body: "Niekto sa pokúsil založiť nový účet Kvitbit na vašu e-mailovú adresu. Váš existujúci účet zostal bez zmeny.",
    button: "Prihlásiť sa do účtu",
    note: "Zabudli ste heslo? Na prihlasovacej stránke môžete požiadať o jednorazový odkaz alebo obnovenie hesla.",
    footer: "Ochrana súkromia pri registrácii",
  },
  uk: {
    subject: "Спроба реєстрації в Kvitbit",
    preheader: "Ваш обліковий запис залишився без змін.",
    heading: "Обліковий запис із цією адресою вже існує",
    body: "Хтось намагався створити новий обліковий запис Kvitbit на Вашу електронну адресу. Ваш наявний обліковий запис залишився без змін.",
    button: "Увійти в обліковий запис",
    note: "Забули пароль? На сторінці входу можна запросити одноразове посилання або скинути пароль.",
    footer: "Конфіденційність під час реєстрації",
  },
  vi: {
    subject: "Có yêu cầu đăng ký Kvitbit bằng email của Quý khách",
    preheader: "Tài khoản của Quý khách không có thay đổi nào.",
    heading: "Tài khoản với email này đã tồn tại",
    body: "Có người đã thử tạo tài khoản Kvitbit mới bằng địa chỉ email của Quý khách. Tài khoản hiện tại của Quý khách không có thay đổi nào.",
    button: "Đăng nhập vào tài khoản",
    note: "Quý khách quên mật khẩu? Trên trang đăng nhập, Quý khách có thể yêu cầu liên kết đăng nhập một lần hoặc đặt lại mật khẩu.",
    footer: "Thông báo quyền riêng tư khi đăng ký",
  },
};

const e01 = (t: E01Verify | E01AlreadyRegistered, locale: Locale): EmailContent => {
  const common = COMMON[locale];
  if (t.variant === "verify") {
    const copy = VERIFY[locale];
    const [before, brand, after] = copy.thanks;
    return {
      locale,
      brand: kvitbitBrand,
      subject: copy.subject,
      preheader: copy.preheader,
      blocks: [
        h(copy.heading),
        p(`${emailGreeting(locale)} ${before}`, strong(brand), after),
        button(copy.button, t.url),
        muted(copy.note(formatDuration(t.validForMinutes, locale))),
      ],
      footer: [common.sentBy, common.accountSecurity],
    };
  }
  const copy = ALREADY_REGISTERED[locale];
  return {
    locale,
    brand: kvitbitBrand,
    subject: copy.subject,
    preheader: copy.preheader,
    blocks: [h(copy.heading), p(copy.body), button(copy.button, t.url), muted(copy.note)],
    footer: [common.sentBy, copy.footer],
  };
};

interface MagicLinkCopy {
  readonly subject: string;
  readonly preheader: (validFor: string) => string;
  readonly heading: string;
  /** Around the account email. */
  readonly intro: Around;
  readonly button: string;
  readonly note: (validFor: string, origin: string) => string;
  readonly origin: (requestedFrom: string) => string;
  readonly footer: string;
}

const MAGIC_LINK: Localized<MagicLinkCopy> = {
  cs: {
    subject: "Jednorázový odkaz pro přihlášení do Kvitbitu",
    preheader: (v) => `Odkaz platí ${v}.`,
    heading: "Přihlášení jedním kliknutím",
    intro: ["Klikněte na tlačítko níže pro bezpečné přihlášení k účtu ", ":"],
    button: "Přihlásit se do Kvitbitu",
    note: (v, o) => `Odkaz je jednorázový a platí ${v}.${o}`,
    origin: (f) => ` Místo požadavku: ${f}.`,
    footer: "Pokud jste přihlášení nevyžádali, odkaz neotvírejte.",
  },
  en: {
    subject: "Your one-time sign-in link for Kvitbit",
    preheader: (v) => `The link is valid for ${v}.`,
    heading: "Sign in with one click",
    intro: ["Click below to sign in to ", ":"],
    button: "Sign in to Kvitbit",
    note: (v, o) => `Single-use link valid for ${v}.${o}`,
    origin: (f) => ` Requested from ${f}.`,
    footer: "If you didn't request this link, you can ignore this email.",
  },
  pl: {
    subject: "Jednorazowy link do logowania w Kvitbit",
    preheader: (v) => `Link jest ważny przez ${v}.`,
    heading: "Logowanie jednym kliknięciem",
    intro: ["Aby bezpiecznie zalogować się do konta ", ", prosimy kliknąć przycisk poniżej:"],
    button: "Zaloguj się do Kvitbit",
    note: (v, o) => `Link jest jednorazowy i ważny przez ${v}.${o}`,
    origin: (f) => ` Miejsce żądania: ${f}.`,
    footer: "Jeśli nie prosili Państwo o logowanie, prosimy nie otwierać linku.",
  },
  sk: {
    subject: "Jednorazový odkaz na prihlásenie do Kvitbitu",
    preheader: (v) => `Odkaz platí ${v}.`,
    heading: "Prihlásenie jedným kliknutím",
    intro: ["Kliknutím na tlačidlo nižšie sa bezpečne prihlásite do účtu ", ":"],
    button: "Prihlásiť sa do Kvitbitu",
    note: (v, o) => `Odkaz je jednorazový a platí ${v}.${o}`,
    origin: (f) => ` Miesto požiadavky: ${f}.`,
    footer: "Ak ste o prihlásenie nežiadali, odkaz neotvárajte.",
  },
  uk: {
    subject: "Одноразове посилання для входу в Kvitbit",
    preheader: (v) => `Посилання дійсне ${v}.`,
    heading: "Вхід одним натисканням",
    intro: ["Натисніть кнопку нижче, щоб безпечно увійти в обліковий запис ", ":"],
    button: "Увійти в Kvitbit",
    note: (v, o) => `Посилання одноразове й дійсне ${v}.${o}`,
    origin: (f) => ` Місце запиту: ${f}.`,
    footer: "Якщо Ви не запитували вхід, не відкривайте посилання.",
  },
  vi: {
    subject: "Liên kết đăng nhập một lần vào Kvitbit",
    preheader: (v) => `Liên kết có hiệu lực trong ${v}.`,
    heading: "Đăng nhập chỉ với một lần nhấn",
    intro: ["Vui lòng nhấn nút bên dưới để đăng nhập an toàn vào tài khoản ", ":"],
    button: "Đăng nhập Kvitbit",
    note: (v, o) => `Liên kết chỉ dùng một lần và có hiệu lực trong ${v}.${o}`,
    origin: (f) => ` Nơi yêu cầu: ${f}.`,
    footer: "Nếu Quý khách không yêu cầu đăng nhập, vui lòng không mở liên kết này.",
  },
};

const e02 = (t: E02MagicLink, locale: Locale): EmailContent => {
  const copy = MAGIC_LINK[locale];
  const validFor = formatDuration(t.validForMinutes, locale);
  const origin = t.requestedFrom === undefined ? "" : copy.origin(t.requestedFrom);
  const [before, after] = copy.intro;
  return {
    locale,
    brand: kvitbitBrand,
    subject: copy.subject,
    preheader: copy.preheader(validFor),
    blocks: [
      h(copy.heading),
      p(before, mono(t.email), after),
      button(copy.button, t.url),
      muted(copy.note(validFor, origin)),
    ],
    footer: [COMMON[locale].sentBy, copy.footer],
  };
};

interface PasswordResetCopy {
  readonly subject: string;
  readonly preheader: (validFor: string) => string;
  readonly heading: string;
  /** Around the account email. */
  readonly intro: Around;
  readonly button: string;
  readonly magicLink: string;
  readonly note: (validFor: string) => string;
}

const PASSWORD_RESET: Localized<PasswordResetCopy> = {
  cs: {
    subject: "Obnovení hesla k účtu Kvitbit",
    preheader: (v) => `Odkaz platí ${v}.`,
    heading: "Nastavení nového hesla",
    intro: ["Obdrželi jsme žádost o změnu hesla pro účet ", "."],
    button: "Nastavit nové heslo",
    magicLink: "Nebo se přihlaste jednorázovým odkazem",
    note: (v) =>
      `Odkaz platí ${v}. Po uložení nového hesla budou odhlášena všechna ostatní zařízení.`,
  },
  en: {
    subject: "Reset your Kvitbit password",
    preheader: (v) => `The link expires in ${v}.`,
    heading: "Choose a new password",
    intro: ["We received a password reset request for ", "."],
    button: "Reset password",
    magicLink: "Or sign in with a one-time link",
    note: (v) => `Expires in ${v}. Setting a new password signs out all other active sessions.`,
  },
  pl: {
    subject: "Resetowanie hasła do konta Kvitbit",
    preheader: (v) => `Link jest ważny przez ${v}.`,
    heading: "Ustawienie nowego hasła",
    intro: ["Otrzymaliśmy prośbę o zmianę hasła do konta ", "."],
    button: "Ustaw nowe hasło",
    magicLink: "Lub zaloguj się jednorazowym linkiem",
    note: (v) =>
      `Link jest ważny przez ${v}. Po zapisaniu nowego hasła wszystkie inne urządzenia zostaną wylogowane.`,
  },
  sk: {
    subject: "Obnovenie hesla k účtu Kvitbit",
    preheader: (v) => `Odkaz platí ${v}.`,
    heading: "Nastavenie nového hesla",
    intro: ["Dostali sme žiadosť o zmenu hesla k účtu ", "."],
    button: "Nastaviť nové heslo",
    magicLink: "Alebo sa prihláste jednorazovým odkazom",
    note: (v) =>
      `Odkaz platí ${v}. Po uložení nového hesla budú všetky ostatné zariadenia odhlásené.`,
  },
  uk: {
    subject: "Скидання пароля до облікового запису Kvitbit",
    preheader: (v) => `Посилання дійсне ${v}.`,
    heading: "Встановлення нового пароля",
    intro: ["Ми отримали запит на зміну пароля до облікового запису ", "."],
    button: "Встановити новий пароль",
    magicLink: "Або увійдіть за одноразовим посиланням",
    note: (v) =>
      `Посилання дійсне ${v}. Після збереження нового пароля на всіх інших пристроях буде виконано вихід.`,
  },
  vi: {
    subject: "Đặt lại mật khẩu tài khoản Kvitbit",
    preheader: (v) => `Liên kết có hiệu lực trong ${v}.`,
    heading: "Đặt mật khẩu mới",
    intro: ["Chúng tôi đã nhận được yêu cầu đổi mật khẩu cho tài khoản ", "."],
    button: "Đặt mật khẩu mới",
    magicLink: "Hoặc đăng nhập bằng liên kết dùng một lần",
    note: (v) =>
      `Liên kết có hiệu lực trong ${v}. Sau khi lưu mật khẩu mới, tất cả các thiết bị khác sẽ bị đăng xuất.`,
  },
};

const e03 = (t: E03PasswordReset, locale: Locale): EmailContent => {
  const copy = PASSWORD_RESET[locale];
  const common = COMMON[locale];
  const validFor = formatDuration(t.validForMinutes, locale);
  const [before, after] = copy.intro;
  return {
    locale,
    brand: kvitbitBrand,
    subject: copy.subject,
    preheader: copy.preheader(validFor),
    blocks: [
      h(copy.heading),
      p(before, mono(t.email), after),
      button(copy.button, t.url),
      ...(t.magicLinkUrl === undefined
        ? []
        : [{ _tag: "Link", label: copy.magicLink, url: t.magicLinkUrl } satisfies Block]),
      muted(copy.note(validFor)),
    ],
    footer: [common.sentBy, common.accountSecurity],
  };
};

interface InvitationCopy {
  readonly subject: (inviter: string, workspace: string) => string;
  readonly preheader: (until: string) => string;
  readonly heading: string;
  readonly intro: (inviter: string, workspace: string, role: Role) => ReadonlyArray<Inline>;
  readonly button: string;
  /** Around the invitee email; the second part takes the validity ("3 dny") and end date. */
  readonly lockedTo: readonly [before: string, after: (days: string, until: string) => string];
  readonly footer: (workspace: string) => string;
}

const roleParts = (role: RoleCopy): ReadonlyArray<Inline> => [
  strong(role.label),
  ` (${role.scope}).`,
];

const INVITATION: Localized<InvitationCopy> = {
  cs: {
    subject: (i, ws) => `${i} vás zve do prostoru ${ws}`,
    preheader: (u) => `Pozvánka platí do ${u}.`,
    heading: "Pozvánka do pracovního prostoru",
    intro: (i, ws, role) => [
      strong(i),
      " vás zve do prostoru ",
      strong(ws),
      " s rolí ",
      ...roleParts(ROLE_COPY.cs[role]),
    ],
    button: "Přijmout pozvánku",
    lockedTo: ["Pozvánka je vázána na adresu ", (d, u) => ` a platí ${d} (do ${u}).`],
    footer: (ws) => `Odesláno službou Kvitbit jménem ${ws}`,
  },
  en: {
    subject: (i, ws) => `${i} invited you to ${ws}`,
    preheader: (u) => `The invitation expires on ${u}.`,
    heading: "You're invited to a workspace",
    intro: (i, ws, role) => [
      strong(i),
      " invited you to join ",
      strong(ws),
      ` as ${EN_ARTICLE[role]} `,
      ...roleParts(ROLE_COPY.en[role]),
    ],
    button: "Accept invitation",
    lockedTo: ["Locked to ", (d, u) => ` · expires in ${d} (${u}).`],
    footer: (ws) => `Sent via Kvitbit on behalf of ${ws}`,
  },
  pl: {
    subject: (i, ws) => `${i} zaprasza Państwa do przestrzeni ${ws}`,
    preheader: (u) => `Zaproszenie jest ważne do ${u}.`,
    heading: "Zaproszenie do przestrzeni roboczej",
    intro: (i, ws, role) => [
      strong(i),
      " zaprasza Państwa do przestrzeni ",
      strong(ws),
      " z rolą ",
      ...roleParts(ROLE_COPY.pl[role]),
    ],
    button: "Przyjmij zaproszenie",
    lockedTo: [
      "Zaproszenie jest przypisane do adresu ",
      (d, u) => ` i jest ważne przez ${d} (do ${u}).`,
    ],
    footer: (ws) => `Wysłano przez Kvitbit w imieniu ${ws}`,
  },
  sk: {
    subject: (i, ws) => `${i} vás pozýva do priestoru ${ws}`,
    preheader: (u) => `Pozvánka platí do ${u}.`,
    heading: "Pozvánka do pracovného priestoru",
    intro: (i, ws, role) => [
      strong(i),
      " vás pozýva do priestoru ",
      strong(ws),
      " s rolou ",
      ...roleParts(ROLE_COPY.sk[role]),
    ],
    button: "Prijať pozvánku",
    lockedTo: ["Pozvánka je viazaná na adresu ", (d, u) => ` a platí ${d} (do ${u}).`],
    footer: (ws) => `Odoslané službou Kvitbit v mene ${ws}`,
  },
  uk: {
    subject: (i, ws) => `${i} запрошує Вас до простору ${ws}`,
    preheader: (u) => `Запрошення дійсне до ${u}.`,
    heading: "Запрошення до робочого простору",
    intro: (i, ws, role) => [
      strong(i),
      " запрошує Вас до простору ",
      strong(ws),
      " з роллю ",
      ...roleParts(ROLE_COPY.uk[role]),
    ],
    button: "Прийняти запрошення",
    lockedTo: ["Запрошення прив’язане до адреси ", (d, u) => ` і дійсне ${d} (до ${u}).`],
    footer: (ws) => `Надіслано через Kvitbit від імені ${ws}`,
  },
  vi: {
    subject: (i, ws) => `${i} mời Quý khách tham gia ${ws}`,
    preheader: (u) => `Lời mời có hiệu lực đến ${u}.`,
    heading: "Lời mời tham gia không gian làm việc",
    intro: (i, ws, role) => [
      strong(i),
      " mời Quý khách tham gia ",
      strong(ws),
      " với vai trò ",
      ...roleParts(ROLE_COPY.vi[role]),
    ],
    button: "Chấp nhận lời mời",
    lockedTo: ["Lời mời chỉ dành cho địa chỉ ", (d, u) => ` và có hiệu lực trong ${d} (đến ${u}).`],
    footer: (ws) => `Được gửi qua Kvitbit thay mặt ${ws}`,
  },
};

const e04 = (t: E04Invitation, locale: Locale): EmailContent => {
  const copy = INVITATION[locale];
  const days = formatDays(locale)(t.validForDays);
  const until = formatDate(t.expiresOn, locale);
  const [lockedBefore, lockedAfter] = copy.lockedTo;
  return {
    locale,
    brand: workspaceBrand(t.workspace, locale),
    subject: copy.subject(t.inviterName, t.workspace.name),
    preheader: copy.preheader(until),
    blocks: [
      h(copy.heading),
      p(...copy.intro(t.inviterName, t.workspace.name, t.role)),
      button(copy.button, t.url),
      muted(lockedBefore, mono(t.inviteeEmail), lockedAfter(days, until)),
    ],
    footer: [copy.footer(t.workspace.name)],
  };
};

const shareAction = (url: string | undefined, label: string): ReadonlyArray<Block> =>
  url === undefined ? [] : [button(label, url)];

interface DeliveryCopy {
  readonly heading: (kind: KindCopy, number: string) => string;
  /** Share button: view the document, mentioning the QR code when it has one. */
  readonly view: (object: string, withQr: boolean) => string;
}

const DELIVERY: Localized<DeliveryCopy> = {
  cs: {
    heading: (k, n) => `Zasíláme ${k.object} č. ${n}`,
    view: (o, qr) => `Zobrazit ${o}${qr ? " a QR kód" : ""}`,
  },
  en: {
    heading: (k, n) => `${k.name} ${n}`,
    view: (o, qr) => `View ${o}${qr ? " & QR code" : ""}`,
  },
  pl: {
    heading: (k, n) => `Przesyłamy ${k.object} nr ${n}`,
    view: (o, qr) => `Wyświetl ${o}${qr ? " i kod QR" : ""}`,
  },
  sk: {
    heading: (k, n) => `Zasielame ${k.object} č. ${n}`,
    view: (o, qr) => `Zobraziť ${o}${qr ? " a QR kód" : ""}`,
  },
  uk: {
    heading: (k, n) => `Надсилаємо ${k.object} № ${n}`,
    view: (o, qr) => `Переглянути ${o}${qr ? " і QR-код" : ""}`,
  },
  vi: {
    heading: (k, n) => `${k.name} số ${n}`,
    view: (o, qr) => `Xem ${o}${qr ? " và mã QR" : ""}`,
  },
};

const e05 = (t: E05DocumentDelivery, locale: Locale): EmailContent => {
  const kind = KIND_COPY[locale][t.documentKind];
  const copy = DELIVERY[locale];
  const amount = formatMoney(t.amount, locale);
  return {
    locale,
    brand: workspaceBrand(t.workspace, locale),
    subject:
      nonBlank(t.subject) ?? `${kind.name} ${t.documentNumber} — ${t.workspace.name} (${amount})`,
    preheader: `${kind.amountLabel}: ${amount}`,
    blocks: [
      h(copy.heading(kind, t.documentNumber)),
      ...deliveryMessage(t, locale, kind),
      deliverySummary(t, locale, kind.amountLabel, amount),
      ...(t.attachment === undefined
        ? []
        : [
            {
              _tag: "Attachment",
              filename: t.attachment.filename,
              size: formatFileSize(t.attachment.sizeBytes, locale),
            } satisfies Block,
          ]),
      ...shareAction(t.shareUrl, copy.view(kind.object, t.paymentQr !== undefined)),
    ],
    footer: issuerFooter(locale, t.workspace, t.footer),
  };
};

const deliveryMessage = (
  t: E05DocumentDelivery,
  locale: Locale,
  kind: KindCopy,
): ReadonlyArray<Block> => {
  const message = nonBlank(t.message);
  if (message !== undefined) return messageBlocks(message);

  return [
    p(
      emailGreeting(locale),
      br,
      defaultDocumentEmailMessage(locale)({
        number: t.documentNumber,
        object: kind.object,
        attached: t.attachment !== undefined,
        payable: PAYABLE[t.documentKind],
        paymentQr: t.paymentQr,
      }),
    ),
  ];
};

const deliverySummary = (
  t: E05DocumentDelivery,
  locale: Locale,
  amountLabel: string,
  amount: string,
): Block => {
  const common = COMMON[locale];
  const summary: Array<{ label: string; value: string; mono?: boolean; emphasis?: boolean }> = [
    { label: amountLabel, value: amount, emphasis: true },
  ];
  if (t.dueDate !== undefined)
    summary.push({ label: common.dueDate, value: formatDate(t.dueDate, locale), mono: true });
  if (t.variableSymbol !== undefined)
    summary.push({ label: common.variableSymbol, value: t.variableSymbol, mono: true });
  if (t.bankAccount !== undefined)
    summary.push({ label: common.bankAccount, value: t.bankAccount, mono: true });
  return { _tag: "Summary", items: summary };
};

interface ReminderCopy {
  /** Days past due in the subject: "3 dny po splatnosti". */
  readonly overdue: (days: string) => string;
  /** The same phrase as a standalone label; differs only where it starts with a word (vi). */
  readonly pill: (days: string) => string;
  readonly subject: (kind: KindCopy, number: string, overdue: string) => string;
  readonly preheader: (amount: string) => string;
  readonly heading: (kind: KindCopy, number: string) => string;
  readonly remaining: string;
  /** Share button: open the document, naming its payment QR when it has one. */
  readonly open: (object: string, qr: E06OverdueReminder["paymentQr"]) => string;
}

const REMINDER: Localized<ReminderCopy> = {
  cs: {
    overdue: (d) => `${d} po splatnosti`,
    pill: (d) => `${d} po splatnosti`,
    subject: (k, n, o) => `Připomínka splatnosti ${k.of} ${n} (${o})`,
    preheader: (a) => `Zbývá uhradit ${a}.`,
    heading: (k, n) => `Připomínka úhrady ${k.of} ${n}`,
    remaining: "Zbývá uhradit",
    // Czech names the SPAYD scheme (QR Platba); EPC stays a generic QR code.
    open: (o, qr) => {
      let suffix = "";
      if (qr === "spayd") suffix = " a QR Platbu";
      else if (qr === "epc") suffix = " a QR kód";
      return `Otevřít ${o}${suffix}`;
    },
  },
  en: {
    overdue: (d) => `${d} overdue`,
    pill: (d) => `${d} overdue`,
    subject: (k, n, o) => `Reminder: ${k.name} ${n} is ${o}`,
    preheader: (a) => `Amount overdue: ${a}.`,
    heading: (_, n) => `Payment reminder for ${n}`,
    remaining: "Amount overdue",
    open: (o, qr) => `Open ${o}${qr === undefined ? "" : " & QR payment"}`,
  },
  pl: {
    overdue: (d) => `${d} po terminie`,
    pill: (d) => `${d} po terminie`,
    subject: (k, n, o) => `Przypomnienie o płatności ${k.of} ${n} (${o})`,
    preheader: (a) => `Pozostało do zapłaty: ${a}.`,
    heading: (k, n) => `Przypomnienie o zapłacie ${k.of} ${n}`,
    remaining: "Pozostało do zapłaty",
    open: (o, qr) => `Otwórz ${o}${qr === undefined ? "" : " i kod QR do płatności"}`,
  },
  sk: {
    overdue: (d) => `${d} po splatnosti`,
    pill: (d) => `${d} po splatnosti`,
    subject: (k, n, o) => `Pripomienka splatnosti ${k.of} ${n} (${o})`,
    preheader: (a) => `Zostáva uhradiť ${a}.`,
    heading: (k, n) => `Pripomienka úhrady ${k.of} ${n}`,
    remaining: "Zostáva uhradiť",
    open: (o, qr) => `Otvoriť ${o}${qr === undefined ? "" : " a QR kód na platbu"}`,
  },
  uk: {
    overdue: (d) => `${d} прострочення`,
    pill: (d) => `${d} прострочення`,
    subject: (k, n, o) => `Нагадування про оплату ${k.of} ${n} (${o})`,
    preheader: (a) => `Залишилося сплатити ${a}.`,
    heading: (k, n) => `Нагадування про оплату ${k.of} ${n}`,
    remaining: "Залишилося сплатити",
    open: (o, qr) => `Відкрити ${o}${qr === undefined ? "" : " і QR-код для оплати"}`,
  },
  vi: {
    overdue: (d) => `quá hạn ${d}`,
    pill: (d) => `Quá hạn ${d}`,
    subject: (k, n, o) => `Nhắc thanh toán ${k.of} ${n} (${o})`,
    preheader: (a) => `Số tiền còn phải thanh toán: ${a}.`,
    heading: (k, n) => `Nhắc thanh toán ${k.of} ${n}`,
    remaining: "Số tiền còn phải thanh toán",
    open: (o, qr) => `Mở ${o}${qr === undefined ? "" : " và mã QR thanh toán"}`,
  },
};

const e06 = (t: E06OverdueReminder, locale: Locale): EmailContent => {
  const kind = KIND_COPY[locale][t.documentKind];
  const copy = REMINDER[locale];
  const amount = formatMoney(t.amountDue, locale);
  const days = formatDays(locale)(t.daysOverdue);
  const overdue = copy.overdue(days);
  const due = formatDate(t.dueDate, locale);
  const { beforeNumber, afterNumber } = defaultReminderEmailMessage(locale)({ of: kind.of, due });
  const defaultMessage = p(
    emailGreeting(locale),
    br,
    beforeNumber,
    mono(t.documentNumber),
    afterNumber,
  );
  return {
    locale,
    brand: workspaceBrand(t.workspace, locale),
    subject: nonBlank(t.subject) ?? copy.subject(kind, t.documentNumber, overdue),
    preheader: copy.preheader(amount),
    blocks: [
      { _tag: "Pill", tone: "warn", text: copy.pill(days) },
      h(copy.heading(kind, t.documentNumber)),
      ...(nonBlank(t.message) === undefined ? [defaultMessage] : messageBlocks(t.message ?? "")),
      {
        _tag: "Summary",
        items: [
          { label: copy.remaining, value: amount, emphasis: true },
          ...(t.variableSymbol === undefined
            ? []
            : [
                {
                  label: COMMON[locale].variableSymbol,
                  value: t.variableSymbol,
                  mono: true,
                },
              ]),
        ],
      },
      ...shareAction(t.shareUrl, copy.open(kind.object, t.paymentQr)),
    ],
    footer: issuerFooter(locale, t.workspace, t.footer),
  };
};

interface ConfirmEmailCopy {
  readonly subject: string;
  readonly preheader: (validFor: string) => string;
  readonly heading: string;
  /** Around the old and the new email. */
  readonly intro: readonly [before: string, between: string, after: string];
  readonly button: string;
  readonly note: (validFor: string) => string;
}

const CONFIRM_EMAIL: Localized<ConfirmEmailCopy> = {
  cs: {
    subject: "Potvrďte novou e-mailovou adresu — Kvitbit",
    preheader: (v) => `Odkaz platí ${v}.`,
    heading: "Potvrzení změny e-mailu",
    intro: ["Klikněte na tlačítko níže pro dokončení změny přihlašovacího e-mailu z ", " na ", "."],
    button: "Potvrdit nový e-mail",
    note: (v) => `Odkaz platí ${v}.`,
  },
  en: {
    subject: "Confirm your new email address — Kvitbit",
    preheader: (v) => `The link expires in ${v}.`,
    heading: "Confirm email change",
    intro: ["Click below to finish changing your sign-in email from ", " to ", "."],
    button: "Confirm new email",
    note: (v) => `Link expires in ${v}.`,
  },
  pl: {
    subject: "Potwierdzenie nowego adresu e-mail — Kvitbit",
    preheader: (v) => `Link jest ważny przez ${v}.`,
    heading: "Potwierdzenie zmiany adresu e-mail",
    intro: [
      "Aby dokończyć zmianę adresu e-mail do logowania z ",
      " na ",
      ", prosimy kliknąć przycisk poniżej.",
    ],
    button: "Potwierdź nowy adres e-mail",
    note: (v) => `Link jest ważny przez ${v}.`,
  },
  sk: {
    subject: "Potvrďte novú e-mailovú adresu — Kvitbit",
    preheader: (v) => `Odkaz platí ${v}.`,
    heading: "Potvrdenie zmeny e-mailu",
    intro: ["Kliknutím na tlačidlo nižšie dokončíte zmenu prihlasovacieho e-mailu z ", " na ", "."],
    button: "Potvrdiť nový e-mail",
    note: (v) => `Odkaz platí ${v}.`,
  },
  uk: {
    subject: "Підтвердьте нову електронну адресу — Kvitbit",
    preheader: (v) => `Посилання дійсне ${v}.`,
    heading: "Підтвердження зміни електронної адреси",
    intro: [
      "Натисніть кнопку нижче, щоб завершити зміну електронної адреси для входу з ",
      " на ",
      ".",
    ],
    button: "Підтвердити нову адресу",
    note: (v) => `Посилання дійсне ${v}.`,
  },
  vi: {
    subject: "Xác nhận địa chỉ email mới — Kvitbit",
    preheader: (v) => `Liên kết có hiệu lực trong ${v}.`,
    heading: "Xác nhận thay đổi email",
    intro: ["Vui lòng nhấn nút bên dưới để hoàn tất việc đổi email đăng nhập từ ", " sang ", "."],
    button: "Xác nhận email mới",
    note: (v) => `Liên kết có hiệu lực trong ${v}.`,
  },
};

interface EmailChangeNoticeCopy {
  readonly subject: string;
  readonly heading: string;
  /** Around the new email. */
  readonly body: Around;
  readonly footer: string;
}

const EMAIL_CHANGE_NOTICE: Localized<EmailChangeNoticeCopy> = {
  cs: {
    subject: "Bezpečnostní upozornění: požadavek na změnu e-mailu",
    heading: "Byla vyžádána změna e-mailu",
    body: [
      "U vašeho účtu byla vyžádána změna e-mailu na ",
      ". Pokud jste tuto změnu neprovedli vy, ihned si změňte heslo a odhlaste ostatní zařízení.",
    ],
    footer: "Oznámení na původní adresu",
  },
  en: {
    subject: "Security alert: email change requested",
    heading: "Email change requested",
    body: [
      "A request was made to change your account email to ",
      ". If this wasn't you, change your password and sign out other devices immediately.",
    ],
    footer: "Sent to your previous address",
  },
  pl: {
    subject: "Alert bezpieczeństwa: prośba o zmianę adresu e-mail",
    heading: "Zażądano zmiany adresu e-mail",
    body: [
      "Dla Państwa konta zażądano zmiany adresu e-mail na ",
      ". Jeśli to nie byli Państwo, prosimy niezwłocznie zmienić hasło i wylogować pozostałe urządzenia.",
    ],
    footer: "Powiadomienie wysłane na poprzedni adres",
  },
  sk: {
    subject: "Bezpečnostné upozornenie: žiadosť o zmenu e-mailu",
    heading: "Bola vyžiadaná zmena e-mailu",
    body: [
      "Pre váš účet bola vyžiadaná zmena e-mailu na ",
      ". Ak ste túto zmenu nevykonali vy, ihneď si zmeňte heslo a odhláste ostatné zariadenia.",
    ],
    footer: "Oznámenie na pôvodnú adresu",
  },
  uk: {
    subject: "Сповіщення безпеки: запит на зміну електронної адреси",
    heading: "Надійшов запит на зміну електронної адреси",
    body: [
      "Для Вашого облікового запису надійшов запит на зміну електронної адреси на ",
      ". Якщо це були не Ви, негайно змініть пароль і вийдіть з облікового запису на інших пристроях.",
    ],
    footer: "Сповіщення надіслано на попередню адресу",
  },
  vi: {
    subject: "Cảnh báo bảo mật: yêu cầu thay đổi email",
    heading: "Đã có yêu cầu thay đổi email",
    body: [
      "Đã có yêu cầu đổi email của tài khoản Quý khách sang ",
      ". Nếu không phải Quý khách thực hiện, vui lòng đổi mật khẩu và đăng xuất khỏi các thiết bị khác ngay lập tức.",
    ],
    footer: "Thông báo gửi đến địa chỉ email cũ",
  },
};

const e07 = (t: E07ConfirmNew | E07NoticeOld, locale: Locale): EmailContent => {
  const common = COMMON[locale];
  if (t.variant === "confirm_new") {
    const copy = CONFIRM_EMAIL[locale];
    const validFor = formatDuration(t.validForMinutes, locale);
    const [before, between, after] = copy.intro;
    return {
      locale,
      brand: kvitbitBrand,
      subject: copy.subject,
      preheader: copy.preheader(validFor),
      blocks: [
        h(copy.heading),
        p(before, mono(t.oldEmail), between, mono(t.newEmail), after),
        button(copy.button, t.url),
        muted(copy.note(validFor)),
      ],
      footer: [common.sentBy, common.accountSecurity],
    };
  }
  const copy = EMAIL_CHANGE_NOTICE[locale];
  const [before, after] = copy.body;
  return {
    locale,
    brand: kvitbitBrand,
    subject: copy.subject,
    preheader: common.ifNotYouSecure,
    blocks: [
      { _tag: "Pill", tone: "warn", text: common.securityAlert },
      h(copy.heading),
      p(before, mono(t.newEmail), after),
      button(common.reviewSecurity, t.url),
    ],
    footer: [common.sentBy, copy.footer],
  };
};

interface NeedsAttentionCopy {
  readonly subject: (workspace: string) => string;
  readonly preheader: string;
  readonly pill: string;
  readonly heading: string;
  /** Around the schedule name; the second part takes the occurrence date. */
  readonly body: readonly [before: string, after: (date: string) => string];
  readonly reason: string;
  readonly button: string;
  readonly footer: (workspace: string) => string;
}

const NEEDS_ATTENTION: Localized<NeedsAttentionCopy> = {
  cs: {
    subject: (ws) => `Vyžaduje pozornost: pravidelné vystavení dokladu selhalo (${ws})`,
    preheader: "Místo dokladu vznikl koncept ke kontrole.",
    pill: "Vyžaduje pozornost",
    heading: "Pravidelný doklad nebyl vystaven",
    body: [
      "Plán ",
      (d) =>
        ` se k datu ${d} nepodařilo automaticky vystavit. Místo toho vznikl koncept ke kontrole.`,
    ],
    reason: "Důvod chyby",
    button: "Opravit v Kvitbitu",
    footer: (ws) => `Odesláno službou Kvitbit vlastníkům a administrátorům prostoru ${ws}`,
  },
  en: {
    subject: (ws) => `Action needed: recurring document run failed (${ws})`,
    preheader: "A Draft was created for review instead.",
    pill: "Needs attention",
    heading: "Recurring document could not be issued",
    body: [
      "Schedule ",
      (d) => ` failed to issue automatically for ${d}. A Draft was created for review instead.`,
    ],
    reason: "Reason",
    button: "Resolve in Kvitbit",
    footer: (ws) => `Sent by Kvitbit to Owners & Admins of ${ws}`,
  },
  pl: {
    subject: (ws) => `Wymaga uwagi: cykliczne wystawienie dokumentu nie powiodło się (${ws})`,
    preheader: "Zamiast dokumentu utworzono wersję roboczą do sprawdzenia.",
    pill: "Wymaga uwagi",
    heading: "Nie wystawiono dokumentu cyklicznego",
    body: [
      "Na podstawie harmonogramu ",
      (d) =>
        ` nie udało się automatycznie wystawić dokumentu z datą ${d}. Zamiast tego utworzono wersję roboczą do sprawdzenia.`,
    ],
    reason: "Przyczyna błędu",
    button: "Rozwiąż w Kvitbit",
    footer: (ws) => `Wysłano przez Kvitbit do właścicieli i administratorów przestrzeni ${ws}`,
  },
  sk: {
    subject: (ws) => `Vyžaduje pozornosť: pravidelné vystavenie dokladu zlyhalo (${ws})`,
    preheader: "Namiesto dokladu vznikol koncept na kontrolu.",
    pill: "Vyžaduje pozornosť",
    heading: "Pravidelný doklad nebol vystavený",
    body: [
      "Plán ",
      (d) =>
        ` sa k dátumu ${d} nepodarilo automaticky vystaviť. Namiesto toho vznikol koncept na kontrolu.`,
    ],
    reason: "Dôvod chyby",
    button: "Opraviť v Kvitbite",
    footer: (ws) => `Odoslané službou Kvitbit vlastníkom a administrátorom priestoru ${ws}`,
  },
  uk: {
    subject: (ws) => `Потрібна увага: не вдалося автоматично виставити документ (${ws})`,
    preheader: "Натомість створено чернетку для перевірки.",
    pill: "Потрібна увага",
    heading: "Регулярний документ не виставлено",
    body: [
      "За розкладом ",
      (d) =>
        ` не вдалося автоматично виставити документ на ${d}. Натомість створено чернетку для перевірки.`,
    ],
    reason: "Причина помилки",
    button: "Виправити в Kvitbit",
    footer: (ws) => `Надіслано через Kvitbit власникам і адміністраторам простору ${ws}`,
  },
  vi: {
    subject: (ws) => `Cần xử lý: lập chứng từ định kỳ không thành công (${ws})`,
    preheader: "Thay vào đó, một bản nháp đã được tạo để kiểm tra.",
    pill: "Cần xử lý",
    heading: "Không thể lập chứng từ định kỳ",
    body: [
      "Lịch định kỳ ",
      (d) =>
        ` không thể tự động lập chứng từ cho ngày ${d}. Thay vào đó, một bản nháp đã được tạo để kiểm tra.`,
    ],
    reason: "Lý do lỗi",
    button: "Xử lý trong Kvitbit",
    footer: (ws) => `Kvitbit gửi đến chủ sở hữu và quản trị viên của ${ws}`,
  },
};

const e08 = (t: E08NeedsAttention, locale: Locale): EmailContent => {
  const copy = NEEDS_ATTENTION[locale];
  const [before, after] = copy.body;
  return {
    locale,
    brand: kvitbitBrand,
    subject: copy.subject(t.workspaceName),
    preheader: copy.preheader,
    blocks: [
      { _tag: "Pill", tone: "error", text: copy.pill },
      h(copy.heading),
      p(before, strong(t.scheduleName), after(formatDate(t.occurrenceDate, locale))),
      { _tag: "Note", label: copy.reason, text: t.reason },
      button(copy.button, t.url),
    ],
    footer: [copy.footer(t.workspaceName)],
  };
};

interface SecurityCopy {
  readonly subject: string;
  readonly heading: string;
  /** Around the account email. */
  readonly body: Around;
}

const SECURITY_COPY: Localized<
  Readonly<Record<E09SecurityNotice["variant"], SecurityCopy>> & {
    /** Preheader of `account_deleted`; the others use `COMMON.ifNotYouSecure`. */
    readonly contactSupport: string;
  }
> = {
  cs: {
    password_changed: {
      subject: "Heslo k účtu Kvitbit bylo změněno",
      heading: "Heslo bylo změněno",
      body: [
        "Heslo k účtu ",
        " bylo právě změněno. Pokud jste to nebyli vy, ihned si heslo obnovte a odhlaste ostatní zařízení.",
      ],
    },
    passkey_added: {
      subject: "K účtu Kvitbit byl přidán passkey",
      heading: "Přidán nový passkey",
      body: [
        "K účtu ",
        " byl právě přidán nový passkey. Pokud jste to nebyli vy, passkey odeberte a změňte si heslo.",
      ],
    },
    account_deleted: {
      subject: "Účet Kvitbit byl smazán",
      heading: "Účet byl smazán",
      body: [
        "Účet ",
        " byl smazán i se všemi přihlašovacími údaji. Pokud jste to nebyli vy, ihned kontaktujte podporu Kvitbitu.",
      ],
    },
    contactSupport: "Pokud jste to nebyli vy, kontaktujte podporu.",
  },
  en: {
    password_changed: {
      subject: "Your Kvitbit password was changed",
      heading: "Password changed",
      body: [
        "The password for ",
        " was just changed. If this wasn't you, reset your password and sign out other devices immediately.",
      ],
    },
    passkey_added: {
      subject: "A passkey was added to your Kvitbit account",
      heading: "New passkey added",
      body: [
        "A new passkey was added to ",
        ". If this wasn't you, remove the passkey and change your password.",
      ],
    },
    account_deleted: {
      subject: "Your Kvitbit account was deleted",
      heading: "Account deleted",
      body: [
        "The account ",
        " and its sign-in credentials were deleted. If this wasn't you, contact Kvitbit support immediately.",
      ],
    },
    contactSupport: "If this wasn't you, contact support.",
  },
  pl: {
    password_changed: {
      subject: "Hasło do konta Kvitbit zostało zmienione",
      heading: "Hasło zostało zmienione",
      body: [
        "Hasło do konta ",
        " zostało właśnie zmienione. Jeśli to nie byli Państwo, prosimy niezwłocznie zresetować hasło i wylogować pozostałe urządzenia.",
      ],
    },
    passkey_added: {
      subject: "Do konta Kvitbit dodano klucz dostępu",
      heading: "Dodano nowy klucz dostępu",
      body: [
        "Do konta ",
        " właśnie dodano nowy klucz dostępu. Jeśli to nie byli Państwo, prosimy usunąć ten klucz i zmienić hasło.",
      ],
    },
    account_deleted: {
      subject: "Konto Kvitbit zostało usunięte",
      heading: "Konto zostało usunięte",
      body: [
        "Konto ",
        " zostało usunięte wraz ze wszystkimi danymi logowania. Jeśli to nie byli Państwo, prosimy niezwłocznie skontaktować się z pomocą techniczną Kvitbit.",
      ],
    },
    contactSupport: "Jeśli to nie byli Państwo, prosimy o kontakt z pomocą techniczną.",
  },
  sk: {
    password_changed: {
      subject: "Heslo k účtu Kvitbit bolo zmenené",
      heading: "Heslo bolo zmenené",
      body: [
        "Heslo k účtu ",
        " bolo práve zmenené. Ak ste to neboli vy, ihneď si heslo obnovte a odhláste ostatné zariadenia.",
      ],
    },
    passkey_added: {
      subject: "K účtu Kvitbit bol pridaný prístupový kľúč",
      heading: "Pridaný nový prístupový kľúč",
      body: [
        "K účtu ",
        " bol práve pridaný nový prístupový kľúč. Ak ste to neboli vy, prístupový kľúč odstráňte a zmeňte si heslo.",
      ],
    },
    account_deleted: {
      subject: "Účet Kvitbit bol vymazaný",
      heading: "Účet bol vymazaný",
      body: [
        "Účet ",
        " bol vymazaný aj so všetkými prihlasovacími údajmi. Ak ste to neboli vy, ihneď kontaktujte podporu Kvitbitu.",
      ],
    },
    contactSupport: "Ak ste to neboli vy, kontaktujte podporu.",
  },
  uk: {
    password_changed: {
      subject: "Пароль до облікового запису Kvitbit змінено",
      heading: "Пароль змінено",
      body: [
        "Пароль до облікового запису ",
        " щойно змінено. Якщо це були не Ви, негайно скиньте пароль і вийдіть з облікового запису на інших пристроях.",
      ],
    },
    passkey_added: {
      subject: "До облікового запису Kvitbit додано ключ доступу",
      heading: "Додано новий ключ доступу",
      body: [
        "До облікового запису ",
        " щойно додано новий ключ доступу. Якщо це були не Ви, видаліть цей ключ доступу та змініть пароль.",
      ],
    },
    account_deleted: {
      subject: "Обліковий запис Kvitbit видалено",
      heading: "Обліковий запис видалено",
      body: [
        "Обліковий запис ",
        " видалено разом з усіма даними для входу. Якщо це були не Ви, негайно зверніться до служби підтримки Kvitbit.",
      ],
    },
    contactSupport: "Якщо це були не Ви, зверніться до служби підтримки.",
  },
  vi: {
    password_changed: {
      subject: "Mật khẩu tài khoản Kvitbit đã được thay đổi",
      heading: "Mật khẩu đã được thay đổi",
      body: [
        "Mật khẩu của tài khoản ",
        " vừa được thay đổi. Nếu không phải Quý khách thực hiện, vui lòng đặt lại mật khẩu và đăng xuất khỏi các thiết bị khác ngay lập tức.",
      ],
    },
    passkey_added: {
      subject: "Khóa truy cập mới đã được thêm vào tài khoản Kvitbit",
      heading: "Đã thêm khóa truy cập mới",
      body: [
        "Một khóa truy cập mới vừa được thêm vào tài khoản ",
        ". Nếu không phải Quý khách thực hiện, vui lòng xóa khóa truy cập này và đổi mật khẩu.",
      ],
    },
    account_deleted: {
      subject: "Tài khoản Kvitbit đã bị xóa",
      heading: "Tài khoản đã bị xóa",
      body: [
        "Tài khoản ",
        " cùng toàn bộ thông tin đăng nhập đã bị xóa. Nếu không phải Quý khách thực hiện, vui lòng liên hệ ngay với bộ phận hỗ trợ của Kvitbit.",
      ],
    },
    contactSupport: "Nếu không phải Quý khách thực hiện, vui lòng liên hệ bộ phận hỗ trợ.",
  },
};

const e09 = (t: E09SecurityNotice, locale: Locale): EmailContent => {
  const common = COMMON[locale];
  const copy = SECURITY_COPY[locale];
  const [before, after] = copy[t.variant].body;
  return {
    locale,
    brand: kvitbitBrand,
    subject: copy[t.variant].subject,
    preheader: t.variant === "account_deleted" ? copy.contactSupport : common.ifNotYouSecure,
    blocks: [
      { _tag: "Pill", tone: "warn", text: common.securityAlert },
      h(copy[t.variant].heading),
      p(before, mono(t.email), after),
      ...(t.url === undefined ? [] : [button(common.reviewSecurity, t.url)]),
    ],
    footer: [common.sentBy, common.accountSecurity],
  };
};

export const emailContent =
  (locale: Locale) =>
  (template: EmailTemplate): EmailContent => {
    switch (template.id) {
      case "E01":
        return e01(template, locale);
      case "E02":
        return e02(template, locale);
      case "E03":
        return e03(template, locale);
      case "E04":
        return e04(template, locale);
      case "E05":
        return e05(template, locale);
      case "E06":
        return e06(template, locale);
      case "E07":
        return e07(template, locale);
      case "E08":
        return e08(template, locale);
      case "E09":
        return e09(template, locale);
    }
  };
