import { describe, expect, test } from "bun:test";
import {
  type EmailTemplate,
  escapeHtml,
  formatDate,
  formatDuration,
  formatFileSize,
  formatMoney,
  NBSP,
  renderEmail,
} from "@kvitbit/adapters/templates/email";
import { CurrencyCode, IsoDate, LOCALES, type Locale, MoneyMath } from "@kvitbit/domain/contract";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

const money = (amount: string, currency = "CZK") =>
  MoneyMath.make(BigDecimal.fromStringUnsafe(amount), CurrencyCode.make(currency));
/** Writes expected strings with "_" where a U+00A0 must be. */
const nb = Str.replaceAll("_", NBSP);

const workspace = {
  name: "Ateliér Kalný s.r.o.",
  accent: { color: "#0F5D42", onColor: "#FFFFFF" },
};
const footer = {
  address: "Křižíkova 185/35, Praha 8",
  companyId: "09482711",
  replyTo: "fakturace@atelierkalny.cz",
};

const fixtures = {
  "E01 verify": {
    id: "E01",
    variant: "verify",
    url: "https://kvitbit.app/verify?t=abc",
    validForMinutes: 1440,
  },
  "E01 already_registered": {
    id: "E01",
    variant: "already_registered",
    url: "https://kvitbit.app/login",
  },
  E02: {
    id: "E02",
    email: "filip@atelierkalny.cz",
    url: "https://kvitbit.app/magic?t=abc",
    validForMinutes: 15,
    requestedFrom: "Praha, CZ (Chrome · Linux)",
  },
  E03: {
    id: "E03",
    email: "filip@atelierkalny.cz",
    url: "https://kvitbit.app/reset?t=abc",
    validForMinutes: 60,
    magicLinkUrl: "https://kvitbit.app/magic?t=def",
  },
  E04: {
    id: "E04",
    workspace,
    inviterName: "Filip Kalný",
    inviteeEmail: "tomas@atelierkalny.cz",
    role: "member",
    url: "https://kvitbit.app/invite/xyz",
    validForDays: 7,
    expiresOn: IsoDate.make("2026-11-30"),
  },
  E05: {
    id: "E05",
    workspace,
    documentKind: "invoice",
    documentNumber: "2026-0042",
    amount: money("58100"),
    dueDate: IsoDate.make("2026-11-16"),
    variableSymbol: "20260042",
    bankAccount: "2101482910/2010",
    shareUrl: "https://kvitbit.app/i/tok",
    paymentQr: "spayd",
    attachment: { filename: "faktura-2026-0042.pdf", sizeBytes: 65_000 },
    footer,
  },
  E06: {
    id: "E06",
    workspace,
    documentKind: "invoice",
    documentNumber: "2026-0042",
    amountDue: money("58100"),
    dueDate: IsoDate.make("2026-11-16"),
    daysOverdue: 10,
    variableSymbol: "20260042",
    shareUrl: "https://kvitbit.app/i/tok",
    paymentQr: "spayd",
    footer,
  },
  "E07 confirm_new": {
    id: "E07",
    variant: "confirm_new",
    oldEmail: "filip@atelierkalny.cz",
    newEmail: "filip.novy@atelierkalny.cz",
    url: "https://kvitbit.app/email/confirm?t=abc",
    validForMinutes: 60,
  },
  "E07 notice_old": {
    id: "E07",
    variant: "notice_old",
    newEmail: "filip.novy@atelierkalny.cz",
    url: "https://kvitbit.app/settings/security",
  },
  E08: {
    id: "E08",
    workspaceName: "Ateliér Kalný s.r.o.",
    scheduleName: "Měsíční paušál — Nordic Craft GmbH",
    occurrenceDate: IsoDate.make("2026-11-01"),
    reason: "Kontakt nemá e-mail pro automatické odeslání.",
    url: "https://kvitbit.app/w/ak/schedules/1",
  },
  "E09 password_changed": {
    id: "E09",
    variant: "password_changed",
    email: "filip@atelierkalny.cz",
    url: "https://kvitbit.app/account/security",
  },
  "E09 passkey_added": {
    id: "E09",
    variant: "passkey_added",
    email: "filip@atelierkalny.cz",
    url: "https://kvitbit.app/account/security",
  },
  "E09 account_deleted": {
    id: "E09",
    variant: "account_deleted",
    email: "filip@atelierkalny.cz",
  },
} satisfies Record<string, EmailTemplate>;

/** Per fixture and locale: subject, then fragments the text part must contain. */
const expected = {
  "E01 verify": {
    cs: [
      "Potvrďte svou e-mailovou adresu — Kvitbit",
      ["Potvrďte svůj e-mail", nb("Odkaz platí 1_den."), "https://kvitbit.app/verify?t=abc"],
    ],
    en: [
      "Verify your email address — Kvitbit",
      ["Confirm your email", nb("expires in 1_day."), "Verify email address:"],
    ],
    pl: [
      "Potwierdzenie adresu e-mail — Kvitbit",
      [
        "Dzień dobry, dziękujemy za rejestrację w Kvitbit.",
        nb("Link jest ważny przez 1_dzień."),
        "Potwierdź adres e-mail:",
      ],
    ],
    sk: [
      "Potvrďte svoju e-mailovú adresu — Kvitbit",
      ["Dobrý deň, ďakujeme za registráciu v Kvitbite.", nb("Odkaz platí 1_deň.")],
    ],
    uk: [
      "Підтвердьте свою електронну адресу — Kvitbit",
      ["Добрий день, дякуємо за реєстрацію в Kvitbit.", nb("Посилання дійсне 1_день.")],
    ],
    vi: [
      "Xác nhận địa chỉ email — Kvitbit",
      ["Xin chào, cảm ơn Quý khách đã đăng ký Kvitbit.", nb("có hiệu lực trong 1_ngày.")],
    ],
  },
  "E01 already_registered": {
    cs: [
      "Pokus o registraci v Kvitbitu",
      ["Účet s tímto e-mailem už existuje", "https://kvitbit.app/login"],
    ],
    en: ["Sign-up attempt on Kvitbit", ["An account already exists", "Sign in to your account:"]],
    pl: [
      "Próba rejestracji w Kvitbit",
      ["Konto z tym adresem e-mail już istnieje", "Zaloguj się do konta:"],
    ],
    sk: [
      "Pokus o registráciu v Kvitbite",
      ["Účet s týmto e-mailom už existuje", "https://kvitbit.app/login"],
    ],
    uk: [
      "Спроба реєстрації в Kvitbit",
      ["Обліковий запис із цією адресою вже існує", "Увійти в обліковий запис:"],
    ],
    vi: [
      "Có yêu cầu đăng ký Kvitbit bằng email của Quý khách",
      ["Tài khoản với email này đã tồn tại", "Đăng nhập vào tài khoản:"],
    ],
  },
  E02: {
    cs: [
      "Jednorázový odkaz pro přihlášení do Kvitbitu",
      [
        nb("platí 15_minut."),
        "Místo požadavku: Praha, CZ (Chrome · Linux).",
        "filip@atelierkalny.cz",
      ],
    ],
    en: [
      "Your one-time sign-in link for Kvitbit",
      [nb("valid for 15_minutes."), "Sign in to Kvitbit:"],
    ],
    pl: [
      "Jednorazowy link do logowania w Kvitbit",
      [
        nb("ważny przez 15_minut."),
        "Miejsce żądania: Praha, CZ (Chrome · Linux).",
        "filip@atelierkalny.cz",
      ],
    ],
    sk: [
      "Jednorazový odkaz na prihlásenie do Kvitbitu",
      [nb("platí 15_minút."), "Miesto požiadavky: Praha, CZ (Chrome · Linux)."],
    ],
    uk: [
      "Одноразове посилання для входу в Kvitbit",
      [nb("дійсне 15_хвилин."), "Місце запиту: Praha, CZ (Chrome · Linux)."],
    ],
    vi: [
      "Liên kết đăng nhập một lần vào Kvitbit",
      [nb("có hiệu lực trong 15_phút."), "Nơi yêu cầu: Praha, CZ (Chrome · Linux)."],
    ],
  },
  E03: {
    cs: [
      "Obnovení hesla k účtu Kvitbit",
      [nb("Odkaz platí 1_hodinu."), "Nastavit nové heslo:", "https://kvitbit.app/magic?t=def"],
    ],
    en: [
      "Reset your Kvitbit password",
      [nb("Expires in 1_hour."), "Or sign in with a one-time link:"],
    ],
    pl: [
      "Resetowanie hasła do konta Kvitbit",
      [
        nb("Link jest ważny przez 1_godzinę."),
        "Ustaw nowe hasło:",
        "Lub zaloguj się jednorazowym linkiem:",
      ],
    ],
    sk: [
      "Obnovenie hesla k účtu Kvitbit",
      [nb("Odkaz platí 1_hodinu."), "Alebo sa prihláste jednorazovým odkazom:"],
    ],
    uk: [
      "Скидання пароля до облікового запису Kvitbit",
      [nb("Посилання дійсне 1_годину."), "Встановити новий пароль:"],
    ],
    vi: [
      "Đặt lại mật khẩu tài khoản Kvitbit",
      [nb("có hiệu lực trong 1_giờ."), "Đặt mật khẩu mới:"],
    ],
  },
  E04: {
    cs: [
      "Filip Kalný vás zve do prostoru Ateliér Kalný s.r.o.",
      [
        "Filip Kalný vás zve do prostoru Ateliér Kalný s.r.o. s rolí Člen (vystavování dokladů, náklady, kontakty)",
        nb("platí 7_dní (do 30._11._2026)"),
      ],
    ],
    en: [
      "Filip Kalný invited you to Ateliér Kalný s.r.o.",
      ["as a Member (issue documents", nb("expires in 7_days (30_Nov_2026)")],
    ],
    pl: [
      "Filip Kalný zaprasza Państwa do przestrzeni Ateliér Kalný s.r.o.",
      [
        "z rolą Członek (wystawianie dokumentów, wydatki, kontakty)",
        nb("jest ważne przez 7_dni (do 30.11.2026)"),
      ],
    ],
    sk: [
      "Filip Kalný vás pozýva do priestoru Ateliér Kalný s.r.o.",
      [
        "s rolou Člen (vystavovanie dokladov, náklady, kontakty)",
        nb("platí 7_dní (do 30._11._2026)"),
      ],
    ],
    uk: [
      "Filip Kalný запрошує Вас до простору Ateliér Kalný s.r.o.",
      [
        "з роллю Учасник (виставлення документів, витрати, контакти)",
        nb("дійсне 7_днів (до 30.11.2026)"),
      ],
    ],
    vi: [
      "Filip Kalný mời Quý khách tham gia Ateliér Kalný s.r.o.",
      ["với vai trò Thành viên (lập chứng từ", nb("có hiệu lực trong 7_ngày (đến 30/11/2026)")],
    ],
  },
  E05: {
    cs: [
      nb("Faktura 2026-0042 — Ateliér Kalný s.r.o. (58_100,00_Kč)"),
      [
        "Zasíláme fakturu č. 2026-0042",
        nb("Částka k úhradě: 58_100,00_Kč"),
        nb("Datum splatnosti: 16._11._2026"),
        "Variabilní symbol: 20260042",
        "Bankovní účet: 2101482910/2010",
        nb("PDF: faktura-2026-0042.pdf (64_KB)"),
        "Zobrazit fakturu a QR kód:\nhttps://kvitbit.app/i/tok",
        "IČO 09482711 · Reply-To: fakturace@atelierkalny.cz",
      ],
    ],
    en: [
      nb("Invoice 2026-0042 — Ateliér Kalný s.r.o. (CZK_58,100.00)"),
      [
        nb("Total due: CZK_58,100.00"),
        nb("Due date: 16_Nov_2026"),
        "View invoice & QR code:",
        "ID 09482711",
      ],
    ],
    pl: [
      nb("Faktura 2026-0042 — Ateliér Kalný s.r.o. (58_100,00_CZK)"),
      [
        "Przesyłamy fakturę nr 2026-0042",
        "w załączniku przesyłamy fakturę 2026-0042.",
        nb("Kwota do zapłaty: 58_100,00_CZK"),
        "Termin płatności: 16.11.2026",
        "Symbol zmienny: 20260042",
        "Rachunek bankowy: 2101482910/2010",
        nb("PDF: faktura-2026-0042.pdf (64_KB)"),
        "Wyświetl fakturę i kod QR:\nhttps://kvitbit.app/i/tok",
        "IČO 09482711",
      ],
    ],
    sk: [
      nb("Faktúra 2026-0042 — Ateliér Kalný s.r.o. (58_100,00_CZK)"),
      [
        "Zasielame faktúru č. 2026-0042",
        nb("Suma na úhradu: 58_100,00_CZK"),
        nb("Dátum splatnosti: 16._11._2026"),
        "Variabilný symbol: 20260042",
        "Bankový účet: 2101482910/2010",
        "Zobraziť faktúru a QR kód:",
      ],
    ],
    uk: [
      nb("Рахунок-фактура 2026-0042 — Ateliér Kalný s.r.o. (58_100,00_CZK)"),
      [
        "Надсилаємо рахунок № 2026-0042",
        "У додатку надсилаємо рахунок 2026-0042.",
        nb("Сума до сплати: 58_100,00_CZK"),
        "Термін оплати: 16.11.2026",
        "Варіабельний символ: 20260042",
        "Переглянути рахунок і QR-код:",
      ],
    ],
    vi: [
      nb("Hóa đơn 2026-0042 — Ateliér Kalný s.r.o. (58.100,00_CZK)"),
      [
        "Hóa đơn số 2026-0042",
        nb("Số tiền cần thanh toán: 58.100,00_CZK"),
        "Hạn thanh toán: 16/11/2026",
        "Ký hiệu biến số: 20260042",
        "Xem hóa đơn và mã QR:",
      ],
    ],
  },
  E06: {
    cs: [
      nb("Připomínka splatnosti faktury 2026-0042 (10_dní po splatnosti)"),
      [
        nb("[10_dní po splatnosti]"),
        nb("se splatností 16._11._2026"),
        nb("Zbývá uhradit: 58_100,00_Kč"),
      ],
    ],
    en: [
      nb("Reminder: Invoice 2026-0042 is 10_days overdue"),
      [nb("[10_days overdue]"), nb("(due 16_Nov_2026)"), nb("Amount overdue: CZK_58,100.00")],
    ],
    pl: [
      nb("Przypomnienie o płatności faktury 2026-0042 (10_dni po terminie)"),
      [
        nb("[10_dni po terminie]"),
        "z terminem płatności 16.11.2026",
        nb("Pozostało do zapłaty: 58_100,00_CZK"),
      ],
    ],
    sk: [
      nb("Pripomienka splatnosti faktúry 2026-0042 (10_dní po splatnosti)"),
      [
        nb("[10_dní po splatnosti]"),
        nb("so splatnosťou 16._11._2026"),
        nb("Zostáva uhradiť: 58_100,00_CZK"),
      ],
    ],
    uk: [
      nb("Нагадування про оплату рахунку 2026-0042 (10_днів прострочення)"),
      [
        nb("[10_днів прострочення]"),
        "зі строком оплати до 16.11.2026",
        nb("Залишилося сплатити: 58_100,00_CZK"),
      ],
    ],
    vi: [
      nb("Nhắc thanh toán hóa đơn 2026-0042 (quá hạn 10_ngày)"),
      [
        nb("[Quá hạn 10_ngày]"),
        "(hạn thanh toán 16/11/2026)",
        nb("Số tiền còn phải thanh toán: 58.100,00_CZK"),
      ],
    ],
  },
  "E07 confirm_new": {
    cs: [
      "Potvrďte novou e-mailovou adresu — Kvitbit",
      ["z filip@atelierkalny.cz na filip.novy@atelierkalny.cz", nb("Odkaz platí 1_hodinu.")],
    ],
    en: [
      "Confirm your new email address — Kvitbit",
      ["Confirm new email:", nb("expires in 1_hour.")],
    ],
    pl: [
      "Potwierdzenie nowego adresu e-mail — Kvitbit",
      [
        "z filip@atelierkalny.cz na filip.novy@atelierkalny.cz",
        nb("Link jest ważny przez 1_godzinę."),
      ],
    ],
    sk: [
      "Potvrďte novú e-mailovú adresu — Kvitbit",
      ["z filip@atelierkalny.cz na filip.novy@atelierkalny.cz", nb("Odkaz platí 1_hodinu.")],
    ],
    uk: [
      "Підтвердьте нову електронну адресу — Kvitbit",
      ["з filip@atelierkalny.cz на filip.novy@atelierkalny.cz", nb("Посилання дійсне 1_годину.")],
    ],
    vi: [
      "Xác nhận địa chỉ email mới — Kvitbit",
      ["từ filip@atelierkalny.cz sang filip.novy@atelierkalny.cz", nb("có hiệu lực trong 1_giờ.")],
    ],
  },
  "E07 notice_old": {
    cs: [
      "Bezpečnostní upozornění: požadavek na změnu e-mailu",
      ["[Bezpečnostní upozornění]", "filip.novy@atelierkalny.cz"],
    ],
    en: [
      "Security alert: email change requested",
      ["[Security alert]", "Review account security:"],
    ],
    pl: [
      "Alert bezpieczeństwa: prośba o zmianę adresu e-mail",
      ["[Alert bezpieczeństwa]", "Sprawdź zabezpieczenia konta:"],
    ],
    sk: [
      "Bezpečnostné upozornenie: žiadosť o zmenu e-mailu",
      ["[Bezpečnostné upozornenie]", "filip.novy@atelierkalny.cz"],
    ],
    uk: [
      "Сповіщення безпеки: запит на зміну електронної адреси",
      ["[Сповіщення безпеки]", "Перевірити безпеку облікового запису:"],
    ],
    vi: [
      "Cảnh báo bảo mật: yêu cầu thay đổi email",
      ["[Cảnh báo bảo mật]", "Kiểm tra bảo mật tài khoản:"],
    ],
  },
  E08: {
    cs: [
      "Vyžaduje pozornost: pravidelné vystavení dokladu selhalo (Ateliér Kalný s.r.o.)",
      ["[Vyžaduje pozornost]", nb("k datu 1._11._2026"), "Důvod chyby:\nKontakt nemá e-mail"],
    ],
    en: [
      "Action needed: recurring document run failed (Ateliér Kalný s.r.o.)",
      ["[Needs attention]", nb("for 1_Nov_2026"), "Reason:"],
    ],
    pl: [
      "Wymaga uwagi: cykliczne wystawienie dokumentu nie powiodło się (Ateliér Kalný s.r.o.)",
      ["[Wymaga uwagi]", "z datą 01.11.2026", "Przyczyna błędu:\nKontakt nemá e-mail"],
    ],
    sk: [
      "Vyžaduje pozornosť: pravidelné vystavenie dokladu zlyhalo (Ateliér Kalný s.r.o.)",
      ["[Vyžaduje pozornosť]", nb("k dátumu 1._11._2026"), "Dôvod chyby:"],
    ],
    uk: [
      "Потрібна увага: не вдалося автоматично виставити документ (Ateliér Kalný s.r.o.)",
      ["[Потрібна увага]", "на 01.11.2026", "Причина помилки:"],
    ],
    vi: [
      "Cần xử lý: lập chứng từ định kỳ không thành công (Ateliér Kalný s.r.o.)",
      ["[Cần xử lý]", "cho ngày 01/11/2026", "Lý do lỗi:"],
    ],
  },
  "E09 password_changed": {
    cs: [
      "Heslo k účtu Kvitbit bylo změněno",
      ["[Bezpečnostní upozornění]", "Heslo k účtu filip@atelierkalny.cz bylo právě změněno."],
    ],
    en: [
      "Your Kvitbit password was changed",
      ["The password for filip@atelierkalny.cz was just changed.", "Review account security:"],
    ],
    pl: [
      "Hasło do konta Kvitbit zostało zmienione",
      ["[Alert bezpieczeństwa]", "Hasło do konta filip@atelierkalny.cz zostało właśnie zmienione."],
    ],
    sk: [
      "Heslo k účtu Kvitbit bolo zmenené",
      ["Heslo k účtu filip@atelierkalny.cz bolo práve zmenené."],
    ],
    uk: [
      "Пароль до облікового запису Kvitbit змінено",
      ["Пароль до облікового запису filip@atelierkalny.cz щойно змінено."],
    ],
    vi: [
      "Mật khẩu tài khoản Kvitbit đã được thay đổi",
      ["Mật khẩu của tài khoản filip@atelierkalny.cz vừa được thay đổi."],
    ],
  },
  "E09 passkey_added": {
    cs: [
      "K účtu Kvitbit byl přidán passkey",
      ["K účtu filip@atelierkalny.cz byl právě přidán nový passkey.", "Zkontrolovat zabezpečení"],
    ],
    en: [
      "A passkey was added to your Kvitbit account",
      ["A new passkey was added to filip@atelierkalny.cz.", "remove the passkey"],
    ],
    pl: [
      "Do konta Kvitbit dodano klucz dostępu",
      ["Do konta filip@atelierkalny.cz właśnie dodano nowy klucz dostępu."],
    ],
    sk: [
      "K účtu Kvitbit bol pridaný prístupový kľúč",
      ["K účtu filip@atelierkalny.cz bol práve pridaný nový prístupový kľúč."],
    ],
    uk: [
      "До облікового запису Kvitbit додано ключ доступу",
      ["До облікового запису filip@atelierkalny.cz щойно додано новий ключ доступу."],
    ],
    vi: [
      "Khóa truy cập mới đã được thêm vào tài khoản Kvitbit",
      ["Một khóa truy cập mới vừa được thêm vào tài khoản filip@atelierkalny.cz."],
    ],
  },
  "E09 account_deleted": {
    cs: ["Účet Kvitbit byl smazán", ["Účet filip@atelierkalny.cz byl smazán"]],
    en: [
      "Your Kvitbit account was deleted",
      ["The account filip@atelierkalny.cz and its sign-in credentials were deleted."],
    ],
    pl: ["Konto Kvitbit zostało usunięte", ["Konto filip@atelierkalny.cz zostało usunięte"]],
    sk: ["Účet Kvitbit bol vymazaný", ["Účet filip@atelierkalny.cz bol vymazaný"]],
    uk: ["Обліковий запис Kvitbit видалено", ["Обліковий запис filip@atelierkalny.cz видалено"]],
    vi: [
      "Tài khoản Kvitbit đã bị xóa",
      ["Tài khoản filip@atelierkalny.cz cùng toàn bộ thông tin đăng nhập đã bị xóa."],
    ],
  },
} satisfies Record<keyof typeof fixtures, Record<Locale, readonly [string, ReadonlyArray<string>]>>;

const LEFTOVERS = ["{{", "undefined", "null", "NaN", "[object Object]"];
const HTML_TAGS = /<[^>]+>/g;
const FRAGMENT_SEPARATOR = /\n|: /;
const FRAGMENT_DELIMITERS = /^\[|\]$|:$/g;
const HTML_TAG = /<\/?[a-z][^>]*>/i;
const UNSAFE_HTML = /<script|<link|@import|javascript:/i;
const CUSTOM_MESSAGE_HTML = /Line one [^<]*<br>Line two<\/p><p[^>]*>Second paragraph/;
const HEADER_LINE_BREAK = /[\r\n]/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const WRAPPED_EMAIL = /word-break:break-all;">a{60}@example\.com/;
const INVOICE_WORDING = /fakt[uú]r|invoice|рахун|hóa đơn/i;

describe("renderEmail: every template in every Locale", () => {
  for (const [name, template] of Rec.toEntries(fixtures)) {
    for (const locale of LOCALES) {
      test(`${name} ${locale}`, () => {
        const out = renderEmail(template, locale);
        const [subject, fragments] = expected[name][locale];
        expect(out.subject).toBe(subject);
        for (const f of fragments) expect(out.text).toContain(f);

        expect(Str.startsWith("<!DOCTYPE html>")(out.html)).toBe(true);
        expect(out.html).toContain(`<html lang="${locale}"`);
        expect(out.html).toContain(
          '<table role="presentation" class="kb-container kb-card" width="600"',
        );
        expect(out.html).toContain("max-width:600px");
        expect(out.html).toContain(`<title>${escapeHtml(subject)}</title>`);
        // The same content reaches the HTML part: labels and values (split at the text part's
        // "Label: value" and line breaks) in its visible text, URLs in an href.
        const htmlText = Fn.pipe(
          out.html,
          Str.replace(HTML_TAGS, ""),
          Str.replaceAll("&nbsp;", NBSP),
          Str.replaceAll("&amp;", "&"),
          Str.replaceAll("&#39;", "'"),
          Str.replaceAll("&quot;", '"'),
        );
        for (const f of fragments)
          for (const fragment of Str.split(f, FRAGMENT_SEPARATOR)) {
            const piece = Fn.pipe(fragment, Str.replace(FRAGMENT_DELIMITERS, ""), Str.trim);
            if (piece.length === 0) continue;
            const isUrl = Str.startsWith("http")(piece);
            expect(isUrl ? out.html : htmlText).toContain(
              isUrl ? `href="${escapeHtml(piece)}"` : piece,
            );
          }

        for (const part of [out.subject, out.html, out.text])
          for (const bad of LEFTOVERS) expect(part).not.toContain(bad);
        expect(out.text).not.toMatch(HTML_TAG);
        expect(out.html).not.toContain(NBSP);
        expect(out.html).not.toMatch(UNSAFE_HTML);
      });
    }
  }

  test("account emails carry the Kvitbit tile, workspace emails the Workspace initials and accent", () => {
    const e02 = renderEmail(fixtures.E02, "cs").html;
    expect(e02).toContain(">K</div>");
    expect(e02).toContain("background:#111111");
    const e05 = renderEmail(fixtures.E05, "cs").html;
    expect(e05).toContain(">AK</div>");
    expect(e05).toContain(`bgcolor="${workspace.accent.color}"`);
    expect(e05).toContain("color:#FFFFFF");
  });

  test("an invalid accent falls back to brand ink instead of reaching the CSS", () => {
    const html = renderEmail(
      {
        ...fixtures.E04,
        workspace: { name: "X", accent: { color: "red;background:url(x)", onColor: "#FFFFFF" } },
      },
      "en",
    ).html;
    expect(html).not.toContain("url(x)");
    expect(html).toContain('bgcolor="#111111"');
  });
});

test("E09 account_deleted has no account link", () => {
  for (const locale of LOCALES) {
    const out = renderEmail(fixtures["E09 account_deleted"], locale);
    expect(out.html).not.toContain("https://kvitbit.app");
  }
});

describe("HTML escaping of injected values", () => {
  const evil = `<script>alert("x")</script> & 'Co' "Ltd"`;

  test("names, notes, messages and subjects are escaped in HTML and kept verbatim in text", () => {
    const out = renderEmail(
      {
        id: "E05",
        workspace: { name: evil },
        documentKind: "invoice",
        documentNumber: "<b>1</b>",
        amount: money("1"),
        shareUrl: "https://kvitbit.app/i/a?x=1&y=2",
        subject: `Subj ${evil}`,
        message: `Line one ${evil}\nLine two\n\nSecond paragraph`,
        footer: { replyTo: `a"b@c.cz` },
      },
      "cs",
    );
    expect(out.html).not.toContain("<script>");
    expect(out.html).not.toContain("<b>1</b>");
    expect(out.html).toContain(
      "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;Co&#39; &quot;Ltd&quot;",
    );
    expect(out.html).toContain('href="https://kvitbit.app/i/a?x=1&amp;y=2"');
    expect(out.html).toContain("Line two");
    expect(out.html).toMatch(CUSTOM_MESSAGE_HTML);
    expect(out.html).toContain("a&quot;b@c.cz");
    expect(out.subject).toBe(`Subj ${evil}`);
    expect(out.text).toContain(evil);
  });

  test("E08 reason and schedule name, E04 inviter are escaped", () => {
    const e08 = renderEmail(
      {
        ...fixtures.E08,
        reason: evil,
        scheduleName: evil,
      },
      "en",
    ).html;
    const e04 = renderEmail({ ...fixtures.E04, inviterName: evil }, "cs").html;
    for (const html of [e08, e04]) {
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;");
    }
  });

  test("non-http(s) links never reach the email", () => {
    const out = renderEmail(
      { id: "E01", variant: "already_registered", url: "javascript:alert(1)" },
      "en",
    );
    expect(out.html).not.toContain("javascript:");
    expect(out.html).toContain('href="#"');
    expect(out.text).not.toContain("javascript:");
  });
});

describe("formatting", () => {
  test("money: cs uses NBSP groups and NBSP before the sign; en puts the code first", () => {
    expect(formatMoney(money("12345"), "cs")).toBe(nb("12_345,00_Kč"));
    expect(formatMoney(money("12345"), "en")).toBe(nb("CZK_12,345.00"));
    expect(formatMoney(money("1234567.891"), "cs")).toBe(nb("1_234_567,89_Kč"));
    expect(formatMoney(money("0.005"), "en")).toBe(nb("CZK_0.01"));
    expect(formatMoney(money("-1234.5", "EUR"), "cs")).toBe(nb("-1_234,50_€"));
    expect(formatMoney(money("-1234.5", "EUR"), "en")).toBe(nb("-EUR_1,234.50"));
    expect(formatMoney(money("999", "USD"), "cs")).toBe(nb("999,00_USD"));
    expect(formatMoney(money("1500", "JPY"), "cs")).toBe(nb("1_500_JPY"));
    expect(formatMoney(money("1500", "JPY"), "en")).toBe(nb("JPY_1,500"));
    expect(formatMoney(money("0"), "cs")).toBe(nb("0,00_Kč"));
  });

  test("dates", () => {
    expect(formatDate(IsoDate.make("2026-11-16"), "cs")).toBe(nb("16._11._2026"));
    expect(formatDate(IsoDate.make("2026-01-05"), "cs")).toBe(nb("5._1._2026"));
    expect(formatDate(IsoDate.make("2026-11-16"), "en")).toBe(nb("16_Nov_2026"));
    expect(formatDate(IsoDate.make("2026-01-05"), "en")).toBe(nb("5_Jan_2026"));
  });

  test("durations use Czech plural forms", () => {
    expect(formatDuration(1, "cs")).toBe(nb("1_minutu"));
    expect(formatDuration(3, "cs")).toBe(nb("3_minuty"));
    expect(formatDuration(15, "cs")).toBe(nb("15_minut"));
    expect(formatDuration(120, "cs")).toBe(nb("2_hodiny"));
    expect(formatDuration(1440 * 7, "cs")).toBe(nb("7_dní"));
    expect(formatDuration(1440 * 2, "cs")).toBe(nb("2_dny"));
    expect(formatDuration(90, "en")).toBe(nb("90_minutes"));
    expect(formatDuration(60, "en")).toBe(nb("1_hour"));
  });

  test("file sizes", () => {
    expect(formatFileSize(65_000, "cs")).toBe(nb("64_KB"));
    expect(formatFileSize(1, "en")).toBe(nb("1_KB"));
    expect(formatFileSize(1_572_864, "cs")).toBe(nb("1,5_MB"));
    expect(formatFileSize(1_572_864, "en")).toBe(nb("1.5_MB"));
  });

  test("money in pl, sk, uk: NBSP groups, decimal comma, ISO code after the amount", () => {
    for (const locale of ["pl", "sk", "uk"] as const) {
      expect(formatMoney(money("12345"), locale)).toBe(nb("12_345,00_CZK"));
      expect(formatMoney(money("-1234.5", "EUR"), locale)).toBe(nb("-1_234,50_EUR"));
      expect(formatMoney(money("1500", "JPY"), locale)).toBe(nb("1_500_JPY"));
    }
  });

  test("money in vi: dot groups, decimal comma, ISO code after the amount", () => {
    expect(formatMoney(money("1234567.891"), "vi")).toBe(nb("1.234.567,89_CZK"));
    expect(formatMoney(money("-1234.5", "EUR"), "vi")).toBe(nb("-1.234,50_EUR"));
    expect(formatMoney(money("0"), "vi")).toBe(nb("0,00_CZK"));
  });

  test.each([
    ["pl", 1, "1_minutę"],
    ["pl", 2, "2_minuty"],
    ["pl", 5, "5_minut"],
    ["pl", 12, "12_minut"],
    ["pl", 22, "22_minuty"],
    ["pl", 25, "25_minut"],
    ["sk", 1, "1_minútu"],
    ["sk", 2, "2_minúty"],
    ["sk", 5, "5_minút"],
    ["sk", 22, "22_minút"],
    ["uk", 1, "1_хвилину"],
    ["uk", 2, "2_хвилини"],
    ["uk", 5, "5_хвилин"],
    ["uk", 11, "11_хвилин"],
    ["uk", 12, "12_хвилин"],
    ["uk", 21, "21_хвилину"],
    ["uk", 22, "22_хвилини"],
    ["vi", 1, "1_phút"],
    ["vi", 5, "5_phút"],
    ["en", 1, "1_minute"],
    ["en", 22, "22_minutes"],
    ["cs", 22, "22_minut"],
  ] as const)("duration %s %d minutes", (locale, minutes, text) => {
    expect(formatDuration(minutes, locale)).toBe(nb(text));
  });

  test("durations in whole hours and days use each locale's unit", () => {
    expect(formatDuration(60, "pl")).toBe(nb("1_godzinę"));
    expect(formatDuration(60 * 24 * 2, "pl")).toBe(nb("2_dni"));
    expect(formatDuration(60, "sk")).toBe(nb("1_hodinu"));
    expect(formatDuration(60 * 5, "sk")).toBe(nb("5_hodín"));
    expect(formatDuration(1440, "sk")).toBe(nb("1_deň"));
    expect(formatDuration(60 * 2, "uk")).toBe(nb("2_години"));
    expect(formatDuration(1440 * 21, "uk")).toBe(nb("21_день"));
    expect(formatDuration(1440 * 5, "uk")).toBe(nb("5_днів"));
    expect(formatDuration(60 * 3, "vi")).toBe(nb("3_giờ"));
    expect(formatDuration(1440 * 7, "vi")).toBe(nb("7_ngày"));
  });

  test("file sizes use the locale's decimal mark", () => {
    for (const locale of ["pl", "sk", "uk", "vi"] as const) {
      expect(formatFileSize(1_572_864, locale)).toBe(nb("1,5_MB"));
      expect(formatFileSize(65_000, locale)).toBe(nb("64_KB"));
    }
  });

  test("HTML writes NBSP as &nbsp;; text keeps U+00A0", () => {
    const out = renderEmail(fixtures.E05, "cs");
    expect(out.html).toContain("58&nbsp;100,00&nbsp;Kč");
    expect(out.text).toContain(nb("58_100,00_Kč"));
  });
});

describe("document kinds in E05", () => {
  const { paymentQr: _qr, ...base } = fixtures.E05;
  test.each([
    ["proforma", "cs", "Zálohová faktura 2026-0042", "Zobrazit zálohovou fakturu a QR kód"],
    ["payment_tax_document", "cs", "Daňový doklad k přijaté platbě 2026-0042", "Přijatá platba"],
    ["credit_note", "cs", "Opravný daňový doklad 2026-0042", "Zobrazit opravný daňový doklad:"],
    ["credit_note", "en", "Credit note 2026-0042", "Credit amount"],
    ["proforma", "pl", "Faktura proforma 2026-0042", "Wyświetl fakturę proforma i kod QR"],
    ["payment_tax_document", "pl", "Faktura zaliczkowa 2026-0042", "Otrzymana płatność"],
    ["credit_note", "pl", "Faktura korygująca 2026-0042", "Wyświetl fakturę korygującą:"],
    ["proforma", "sk", "Zálohová faktúra 2026-0042", "Zobraziť zálohovú faktúru a QR kód"],
    ["payment_tax_document", "sk", "Daňový doklad k prijatej platbe 2026-0042", "Prijatá platba"],
    ["proforma", "uk", "Рахунок-проформа 2026-0042", "Переглянути рахунок-проформу і QR-код"],
    ["credit_note", "uk", "Коригувальний податковий документ 2026-0042", "Сума коригування"],
    [
      "payment_tax_document",
      "vi",
      "Chứng từ thuế cho khoản thanh toán đã nhận 2026-0042",
      "Số tiền đã nhận",
    ],
    ["credit_note", "vi", "Hóa đơn điều chỉnh 2026-0042", "Xem hóa đơn điều chỉnh:"],
  ] as const)("%s %s", (kind, locale, subjectStart, textFragment) => {
    const qr = kind === "proforma" ? { paymentQr: "spayd" as const } : {};
    const out = renderEmail({ ...base, ...qr, documentKind: kind }, locale);
    expect(Str.startsWith(subjectStart)(out.subject)).toBe(true);
    expect(out.text).toContain(textFragment);
    expect(Str.includes("QR")(out.text)).toBe(kind === "proforma");
  });
});

describe("payment QR wording follows the document's actual QR", () => {
  const e05 = fixtures.E05;
  const e06 = fixtures.E06;
  const { paymentQr: _a, ...e05NoQr } = e05;
  const { paymentQr: _b, ...e06NoQr } = e06;

  test("no QR: no QR promise in E05 or E06, in every Locale", () => {
    for (const locale of LOCALES)
      for (const out of [
        renderEmail(e05NoQr, locale),
        renderEmail({ ...e05NoQr, amount: money("10", "USD") }, locale),
        renderEmail(e06NoQr, locale),
      ]) {
        expect(out.text).not.toContain("QR");
        expect(out.html).not.toContain("QR");
      }
    expect(renderEmail(e05NoQr, "cs").text).toContain("Online náhled s platebními údaji");
    expect(renderEmail(e05NoQr, "en").text).toContain("view payment details online:");
    expect(renderEmail(e06NoQr, "cs").text).toContain("Otevřít fakturu:\n");
  });

  test("EPC (EUR) says QR code, never the Czech QR Platba brand", () => {
    const eur = { amount: money("1200", "EUR"), paymentQr: "epc" as const };
    const cs05 = renderEmail({ ...e05, ...eur }, "cs").text;
    expect(cs05).toContain("včetně QR kódu pro platbu");
    expect(cs05).toContain("Zobrazit fakturu a QR kód:");
    expect(cs05).not.toContain("QR Platb");
    const cs06 = renderEmail({ ...e06, amountDue: eur.amount, paymentQr: "epc" }, "cs").text;
    expect(cs06).toContain("Otevřít fakturu a QR kód:");
    expect(cs06).not.toContain("QR Platb");
    expect(renderEmail({ ...e05, ...eur }, "en").text).toContain("View invoice & QR code:");
  });

  test("SPAYD (CZK) uses QR Platba in cs", () => {
    expect(renderEmail(e05, "cs").text).toContain("včetně QR Platby");
    expect(renderEmail(e06, "cs").text).toContain("Otevřít fakturu a QR Platbu:");
  });
});

describe("subjects and overrides", () => {
  const e05 = fixtures.E05;

  test("line breaks in interpolated names and overrides collapse to one header line", () => {
    const out = renderEmail({ ...e05, workspace: { name: "Ateliér\r\nKalný" } }, "cs");
    expect(out.subject).toBe(nb("Faktura 2026-0042 — Ateliér Kalný (58_100,00_Kč)"));
    expect(renderEmail({ ...e05, subject: " A\n\nB " }, "en").subject).toBe("A B");
    const e04 = fixtures.E04;
    expect(renderEmail({ ...e04, inviterName: "Filip\nKalný" }, "en").subject).not.toMatch(
      HEADER_LINE_BREAK,
    );
  });

  test("blank subject and message overrides fall back to the defaults", () => {
    const out = renderEmail({ ...e05, subject: "  \n ", message: " \n\n " }, "cs");
    expect(Str.startsWith("Faktura 2026-0042")(out.subject)).toBe(true);
    expect(out.text).toContain("v příloze zasíláme fakturu 2026-0042");
  });
});

describe("dark mode", () => {
  test("Kvitbit ink accents carry the dark-mode swap; workspace accents do not", () => {
    const account = renderEmail(fixtures.E03, "cs").html;
    expect(account).toContain(".kb-accent{background:#FAFAFA!important;}");
    expect(account).toContain(".kb-link{color:#FAFAFA!important;}");
    expect(Str.split(account, 'class="kb-accent"').length - 1).toBe(2); // stripe and button cell
    expect(Str.split(account, 'class="kb-on-accent"').length - 1).toBe(2); // tile and button text
    expect(account).toContain('class="kb-link"');
    const ws = renderEmail(fixtures.E05, "cs").html;
    expect(ws).not.toContain('class="kb-accent"');
    expect(ws).not.toContain('class="kb-on-accent"');
    const pill = renderEmail(fixtures.E08, "en").html;
    expect(pill).toContain('class="kb-error"');
  });
});

describe("review round 1 regressions", () => {
  test("initials keep astral letters whole and the HTML stays well-formed", () => {
    const e04 = fixtures.E04;
    for (const name of ["𠮷田商店", "𠮷田 商店", "s.r.o."]) {
      const html = renderEmail({ ...e04, workspace: { name } }, "cs").html;
      // No lone surrogate (String#isWellFormed is outside this repo's TS lib).
      expect(html).not.toMatch(LONE_SURROGATE);
    }
    expect(renderEmail({ ...e04, workspace: { name: "𠮷田 商店" } }, "cs").html).toContain(
      ">𠮷商</div>",
    );
  });

  test("long unbroken values may wrap inside the card", () => {
    const html = renderEmail(
      {
        ...fixtures.E02,
        email: `${Str.repeat(60)("a")}@example.com`,
      },
      "en",
    ).html;
    expect(html).toContain("overflow-wrap:anywhere");
    expect(html).toMatch(WRAPPED_EMAIL);
  });

  test("E08 wording does not assume an Invoice", () => {
    for (const locale of LOCALES) {
      const out = renderEmail(fixtures.E08, locale);
      expect(out.subject + out.text).not.toMatch(INVOICE_WORDING);
    }
  });

  test("E06 uses the workspace reminder subject and message", () => {
    const out = renderEmail(
      {
        ...fixtures.E06,
        subject: "Custom reminder <2026-0042>",
        message: "First custom paragraph.\n\nSecond & last.",
      },
      "en",
    );
    expect(out.subject).toBe("Custom reminder <2026-0042>");
    expect(out.text).toContain("First custom paragraph.\n\nSecond & last.");
    expect(out.text).not.toContain("We have not yet received payment");
    expect(out.html).toContain("First custom paragraph.");
    expect(out.html).toContain("Second &amp; last.");
    expect(out.html).toContain("<title>Custom reminder &lt;2026-0042&gt;</title>");
    expect(out.html).not.toContain("We have not yet received payment");
  });
});
