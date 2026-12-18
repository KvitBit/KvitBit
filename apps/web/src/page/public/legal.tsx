/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
/**
 * Screen 01 — Legal pages (Terms of Service & Privacy Policy).
 * Route kind `terms | privacy`, full copy for every Locale.
 */
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { copy, translator } from "../../app/i18n";
import { type PageContext, type PageReturn, RouteCases } from "../../app/page";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Card, LinkButton, PageHeader, Tabs } from "../../ui/kit";
import { SUPPORT_EMAIL } from "./_shared";

export const Route = RouteCases.Legal;
export type Route = typeof Route.Type;

export const Model = Schema.Struct({
  route: Route,
  kind: Schema.Literals(["terms", "privacy"]),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({});
export type Message = typeof Message.Type;

const local = copy({
  cs: {
    navLabel: "Právní dokumenty",
    updated: "Účinnost od 1. 11. 2026",
    backHome: "Zpět na úvodní stránku",
    termsIntro:
      "Tyto obchodní podmínky upravují používání fakturační služby Kvitbit pro správu dokladů, kontaktů a nákladů.",
    termsS1Title: "1. Rozsah služby",
    termsS1Body:
      "Kvitbit poskytuje webové, mobilní a MCP rozhraní pro vystavování faktur, zálohových faktur, daňových dokladů k platbě a opravných daňových dokladů v souladu s českou a evropskou legislativou.",
    termsS2Title: "2. Účty a pracovní prostory",
    termsS2Body:
      "Za správnost fakturačních údajů, daňového režimu a podání daňových přiznání odpovídá provozovatel příslušného pracovního prostoru. Přístupové tokeny a API klíče chraňte před zneužitím.",
    termsS3Title: "3. Dostupnost a export dat",
    termsS3Body:
      "Své doklady, přílohy a přehledy můžete kdykoli exportovat ve formátech CSV a PDF. V případě vlastního hostingu (self-hosting) odpovídá za zálohy a provoz správce instalace.",
    privacyIntro:
      "Ochrana osobních údajů podle nařízení (EU) 2016/679 (GDPR). Zpracováváme údaje pro provoz vašeho účtu, fakturaci a měření používání služby.",
    privacyS1Title: "1. Jaké údaje zpracováváme",
    privacyS1Body:
      "Identifikační a kontaktní údaje účtu (e-mail, jméno, přístupové klíče), údaje pracovního prostoru (IČO, DIČ, bankovní účty) a data dokladů a kontaktů, které do služby uložíte.",
    privacyS2Title: "2. Soubory cookie a místní úložiště",
    privacyS2Body:
      "Používáme pouze technicky nezbytné soubory cookie pro přihlášenou relaci a uložení předvoleb rozhraní (jazyk, motiv, kontrast). Nepoužíváme reklamní ani sledovací soubory cookie.",
    privacyS3Title: "3. Analytika bez souborů cookie",
    privacyS3Body:
      "Na webu a v mobilní webové aplikaci měříme návštěvnost, dobu návštěvy a výkon stránek pomocí PostHog EU (Frankfurt nad Mohanem, Německo). Adresy stránek posíláme jen v zobecněné podobě bez parametrů a přístupových tokenů. PostHog používá IP adresu a informace o prohlížeči k výpočtu denní statistiky návštěvnosti bez souborů cookie. U přihlášených uživatelů zaznamenáváme také používání funkcí s interním ID uživatele a případně pracovního prostoru. Obsah faktur ani osobní údaje vašich zákazníků do PostHog neposíláme.",
    privacyS4Title: "4. Veřejné odkazy a vaše práva",
    privacyS4Body:
      "Veřejné odkazy na doklady (/i/:token) jsou neveřejné a neindexované vyhledávači. Máte právo na přístup ke svým údajům, jejich opravu, export a smazání účtu v sekci Účet.",
    privacyS5Title: "5. Kontakt",
    privacyS5Body:
      "Kvitbit je osobní projekt, za kterým nestojí žádná firma. Dotazy k vašim údajům a žádosti podle GDPR posílejte na adresu",
  },
  en: {
    navLabel: "Legal documents",
    updated: "Effective from 1 November 2026",
    backHome: "Back to home",
    termsIntro:
      "These terms of service govern your use of Kvitbit for managing invoices, contacts, and expenses.",
    termsS1Title: "1. Scope of service",
    termsS1Body:
      "Kvitbit provides web, mobile, and MCP interfaces for issuing invoices, proformas, payment tax documents, and credit notes aligned with Czech and EU invoicing rules.",
    termsS2Title: "2. Accounts and workspaces",
    termsS2Body:
      "Each workspace owner is responsible for the accuracy of business details, tax regime selection, and statutory filings. Keep session credentials, passkeys, and API keys confidential.",
    termsS3Title: "3. Availability and data portability",
    termsS3Body:
      "You can export your documents, attachments, and reports at any time in CSV and PDF formats. For self-hosted installations, the installation operator is responsible for backups and uptime.",
    privacyIntro:
      "Privacy notice under Regulation (EU) 2016/679 (GDPR). We process data to run your account and invoicing workspaces and measure how the service is used.",
    privacyS1Title: "1. Data we process",
    privacyS1Body:
      "Account details (email, name, passkey credentials), workspace business records (IČO, DIČ, bank accounts), and the documents, expenses, and contacts you store.",
    privacyS2Title: "2. Cookies and local storage",
    privacyS2Body:
      "We use strictly necessary cookies for your authenticated session and UI preferences (language, theme, contrast). We do not use advertising or tracking cookies.",
    privacyS3Title: "3. Cookieless analytics",
    privacyS3Body:
      "We measure page visits, time on page and page performance on our website and mobile web app using PostHog EU (Frankfurt, Germany). We generalise page addresses and remove parameters and access tokens before sending them. PostHog uses IP addresses and browser information to calculate daily visit statistics without cookies. For signed-in activity, we also record which features are used with internal user and, where applicable, workspace IDs. We do not send invoice contents or your customers' personal data to PostHog.",
    privacyS4Title: "4. Shared links and your rights",
    privacyS4Body:
      "Public document share links (/i/:token) are unindexed and revocable at any time. You have the right to access, correct, export, or delete your account data from Account settings.",
    privacyS5Title: "5. Contact",
    privacyS5Body:
      "Kvitbit is a personal project with no registered company behind it. Send questions about your data and requests under the GDPR to",
  },
  pl: {
    navLabel: "Dokumenty prawne",
    updated: "Obowiązuje od 1.11.2026 r.",
    backHome: "Powrót do strony głównej",
    termsIntro:
      "Niniejszy regulamin określa zasady korzystania z usługi fakturowania Kvitbit służącej do zarządzania dokumentami, kontaktami i wydatkami.",
    termsS1Title: "1. Zakres usługi",
    termsS1Body:
      "Kvitbit udostępnia interfejs webowy, mobilny i MCP do wystawiania faktur, faktur proforma, faktur zaliczkowych i faktur korygujących zgodnie z czeskimi i unijnymi przepisami dotyczącymi fakturowania.",
    termsS2Title: "2. Konta i przestrzenie robocze",
    termsS2Body:
      "Za poprawność danych do faktur, wybór reżimu podatkowego i składanie deklaracji podatkowych odpowiada właściciel danej przestrzeni roboczej. Dane logowania, klucze dostępu i klucze API należy chronić przed nieuprawnionym użyciem i zachować w poufności.",
    termsS3Title: "3. Dostępność i eksport danych",
    termsS3Body:
      "Swoje dokumenty, załączniki i raporty możesz w każdej chwili wyeksportować w formatach CSV i PDF. W przypadku instalacji na własnym serwerze (self-hosting) za kopie zapasowe i działanie odpowiada administrator instalacji.",
    privacyIntro:
      "Informacja o ochronie danych osobowych zgodnie z rozporządzeniem (UE) 2016/679 (RODO). Przetwarzamy dane w celu prowadzenia Twojego konta i przestrzeni roboczych do fakturowania oraz pomiaru korzystania z usługi.",
    privacyS1Title: "1. Jakie dane przetwarzamy",
    privacyS1Body:
      "Dane identyfikacyjne i kontaktowe konta (e-mail, imię i nazwisko, klucze dostępu), dane przestrzeni roboczej (IČO, DIČ, rachunki bankowe) oraz dokumenty, wydatki i kontakty, które zapisujesz w usłudze.",
    privacyS2Title: "2. Pliki cookie i pamięć lokalna",
    privacyS2Body:
      "Używamy wyłącznie niezbędnych plików cookie do obsługi sesji po zalogowaniu i zapamiętania preferencji interfejsu (język, motyw, kontrast). Nie używamy reklamowych ani śledzących plików cookie.",
    privacyS3Title: "3. Analityka bez plików cookie",
    privacyS3Body:
      "Odwiedziny, czas spędzony na stronach i ich wydajność w witrynie i w mobilnej aplikacji webowej mierzymy za pomocą PostHog EU (Frankfurt nad Menem, Niemcy). Adresy stron przesyłamy wyłącznie w uogólnionej formie, bez parametrów i tokenów dostępu. PostHog wykorzystuje adres IP i informacje o przeglądarce do obliczania dziennych statystyk odwiedzin bez użycia plików cookie. W przypadku zalogowanych użytkowników rejestrujemy też korzystanie z funkcji wraz z wewnętrznymi identyfikatorami użytkownika i, w stosownych przypadkach, obszaru roboczego. Nie przesyłamy do PostHog treści faktur ani danych osobowych Twoich klientów.",
    privacyS4Title: "4. Linki publiczne i Twoje prawa",
    privacyS4Body:
      "Publiczne linki do dokumentów (/i/:token) nie są nigdzie publikowane ani indeksowane przez wyszukiwarki i można je w każdej chwili unieważnić. Masz prawo dostępu do swoich danych, ich sprostowania i eksportu oraz usunięcia konta w sekcji Konto.",
    privacyS5Title: "5. Kontakt",
    privacyS5Body:
      "Kvitbit to osobisty projekt, za którym nie stoi żadna firma. Pytania dotyczące Twoich danych i wnioski na podstawie RODO prosimy kierować na adres",
  },
  sk: {
    navLabel: "Právne dokumenty",
    updated: "Účinnosť od 1. 11. 2026",
    backHome: "Späť na úvodnú stránku",
    termsIntro:
      "Tieto obchodné podmienky upravujú používanie fakturačnej služby Kvitbit na správu dokladov, kontaktov a nákladov.",
    termsS1Title: "1. Rozsah služby",
    termsS1Body:
      "Kvitbit poskytuje webové, mobilné a MCP rozhranie na vystavovanie faktúr, zálohových faktúr, daňových dokladov k prijatej platbe a opravných daňových dokladov v súlade s českou a európskou legislatívou.",
    termsS2Title: "2. Účty a pracovné priestory",
    termsS2Body:
      "Za správnosť fakturačných údajov, voľbu daňového režimu a podávanie daňových priznaní zodpovedá prevádzkovateľ príslušného pracovného priestoru. Prístupové tokeny, prístupové kľúče a API kľúče chráňte pred zneužitím a uchovávajte ich v tajnosti.",
    termsS3Title: "3. Dostupnosť a export údajov",
    termsS3Body:
      "Svoje doklady, prílohy a prehľady môžete kedykoľvek exportovať vo formátoch CSV a PDF. Pri vlastnom hostingu (self-hosting) zodpovedá za zálohy a prevádzku správca inštalácie.",
    privacyIntro:
      "Ochrana osobných údajov podľa nariadenia (EÚ) 2016/679 (GDPR). Údaje spracúvame na prevádzku vášho účtu, fakturáciu a meranie používania služby.",
    privacyS1Title: "1. Aké údaje spracúvame",
    privacyS1Body:
      "Identifikačné a kontaktné údaje účtu (e-mail, meno, prístupové kľúče), údaje pracovného priestoru (IČO, DIČ, bankové účty) a údaje dokladov, nákladov a kontaktov, ktoré do služby uložíte.",
    privacyS2Title: "2. Súbory cookie a lokálne úložisko",
    privacyS2Body:
      "Používame iba technicky nevyhnutné súbory cookie pre prihlásenú reláciu a uloženie predvolieb rozhrania (jazyk, motív, kontrast). Nepoužívame reklamné ani sledovacie súbory cookie.",
    privacyS3Title: "3. Analytika bez súborov cookie",
    privacyS3Body:
      "Na webe a v mobilnej webovej aplikácii meriame návštevnosť, čas strávený na stránkach a ich výkon pomocou PostHog EU (Frankfurt nad Mohanom, Nemecko). Adresy stránok posielame iba v zovšeobecnenej podobe bez parametrov a prístupových tokenov. PostHog používa IP adresu a informácie o prehliadači na výpočet dennej štatistiky návštevnosti bez súborov cookie. Pri prihlásených používateľoch zaznamenávame aj používanie funkcií s interným ID používateľa a prípadne pracovného priestoru. Obsah faktúr ani osobné údaje vašich zákazníkov do PostHog neposielame.",
    privacyS4Title: "4. Verejné odkazy a vaše práva",
    privacyS4Body:
      "Verejné odkazy na doklady (/i/:token) nie sú nikde zverejnené, vyhľadávače ich neindexujú a môžete ich kedykoľvek zrušiť. Máte právo na prístup k svojim údajom, ich opravu, export a vymazanie účtu v sekcii Účet.",
    privacyS5Title: "5. Kontakt",
    privacyS5Body:
      "Kvitbit je osobný projekt, za ktorým nestojí žiadna firma. Otázky k vašim údajom a žiadosti podľa GDPR posielajte na adresu",
  },
  uk: {
    navLabel: "Юридичні документи",
    updated: "Діє з 1.11.2026",
    backHome: "Повернутися на головну",
    termsIntro:
      "Ці умови використання регулюють користування сервісом Kvitbit для виставлення рахунків, керування документами, контактами та витратами.",
    termsS1Title: "1. Обсяг послуг",
    termsS1Body:
      "Kvitbit надає вебінтерфейс, мобільний інтерфейс та інтерфейс MCP для виставлення рахунків, рахунків-проформ, податкових документів до отриманих платежів і коригувальних податкових документів відповідно до чеського та європейського законодавства.",
    termsS2Title: "2. Облікові записи та робочі простори",
    termsS2Body:
      "За правильність реквізитів для рахунків, вибір податкового режиму та подання податкових декларацій у робочому просторі відповідає його власник. Токени доступу, ключі доступу (passkey) і ключі API захищайте від зловживання та не розголошуйте.",
    termsS3Title: "3. Доступність і експорт даних",
    termsS3Body:
      "Свої документи, вкладення та звіти ви можете будь-коли експортувати у форматах CSV і PDF. У разі власного хостингу (self-hosting) за резервні копії та роботу сервісу відповідає адміністратор інсталяції.",
    privacyIntro:
      "Повідомлення про захист персональних даних відповідно до Регламенту (ЄС) 2016/679 — GDPR (Загальний регламент захисту даних). Ми обробляємо дані для роботи вашого облікового запису, виставлення рахунків і вимірювання використання сервісу.",
    privacyS1Title: "1. Які дані ми обробляємо",
    privacyS1Body:
      "Ідентифікаційні та контактні дані облікового запису (адреса електронної пошти, ім’я, ключі доступу), дані робочого простору (IČO, DIČ, банківські рахунки), а також документи, витрати й контакти, які ви зберігаєте в сервісі.",
    privacyS2Title: "2. Файли cookie та локальне сховище",
    privacyS2Body:
      "Ми використовуємо лише технічно необхідні файли cookie для сеансу після входу та збереження налаштувань інтерфейсу (мова, тема, контраст). Рекламних і відстежувальних файлів cookie ми не використовуємо.",
    privacyS3Title: "3. Аналітика без файлів cookie",
    privacyS3Body:
      "На вебсайті та в мобільному вебзастосунку ми вимірюємо відвідуваність, час перебування на сторінках та їхню швидкодію за допомогою PostHog EU (Франкфурт-на-Майні, Німеччина). Адреси сторінок надсилаємо лише в узагальненому вигляді без параметрів і токенів доступу. PostHog використовує IP-адресу та інформацію про браузер, щоб обчислювати щоденну статистику відвідуваності без файлів cookie. Для авторизованих користувачів також фіксуємо використання функцій із внутрішнім ідентифікатором користувача та, за потреби, робочого простору. Вміст рахунків і персональні дані ваших клієнтів ми до PostHog не надсилаємо.",
    privacyS4Title: "4. Публічні посилання та ваші права",
    privacyS4Body:
      "Публічні посилання на документи (/i/:token) ніде не публікуються, не індексуються пошуковими системами, і ви можете будь-коли їх відкликати. Ви маєте право на доступ до своїх даних, їх виправлення й експорт, а також на видалення облікового запису в розділі «Обліковий запис».",
    privacyS5Title: "5. Контакт",
    privacyS5Body:
      "Kvitbit — особистий проєкт, за яким не стоїть жодна компанія. Запитання щодо ваших даних і запити відповідно до GDPR надсилайте на адресу",
  },
  vi: {
    navLabel: "Văn bản pháp lý",
    updated: "Có hiệu lực từ ngày 01/11/2026",
    backHome: "Quay lại trang chủ",
    termsIntro:
      "Các điều khoản dịch vụ này quy định việc sử dụng dịch vụ lập hóa đơn Kvitbit để quản lý chứng từ, liên hệ và chi phí.",
    termsS1Title: "1. Phạm vi dịch vụ",
    termsS1Body:
      "Kvitbit cung cấp giao diện web, di động và MCP để phát hành hóa đơn, hóa đơn chiếu lệ, chứng từ thuế cho khoản thanh toán và hóa đơn điều chỉnh theo quy định pháp luật của Cộng hòa Séc và EU.",
    termsS2Title: "2. Tài khoản và không gian làm việc",
    termsS2Body:
      "Chủ sở hữu của từng không gian làm việc chịu trách nhiệm về tính chính xác của thông tin lập hóa đơn, việc lựa chọn chế độ thuế và việc nộp tờ khai thuế theo quy định. Bạn cần giữ bí mật token truy cập, khóa truy cập (passkey) và khóa API để tránh bị lạm dụng.",
    termsS3Title: "3. Tính sẵn sàng và xuất dữ liệu",
    termsS3Body:
      "Bạn có thể xuất chứng từ, tệp đính kèm và báo cáo của mình bất cứ lúc nào ở định dạng CSV và PDF. Với bản cài đặt tự lưu trữ (self-hosting), người quản trị bản cài đặt chịu trách nhiệm sao lưu và duy trì hoạt động.",
    privacyIntro:
      "Thông báo về quyền riêng tư theo Quy định (EU) 2016/679 (GDPR). Chúng tôi xử lý dữ liệu để vận hành tài khoản và không gian làm việc lập hóa đơn của bạn, cũng như đo lường mức độ sử dụng dịch vụ.",
    privacyS1Title: "1. Dữ liệu chúng tôi xử lý",
    privacyS1Body:
      "Thông tin định danh và liên hệ của tài khoản (email, tên, khóa truy cập), dữ liệu không gian làm việc (IČO, DIČ, tài khoản ngân hàng) cùng các chứng từ, chi phí và liên hệ mà bạn lưu trong dịch vụ.",
    privacyS2Title: "2. Cookie và bộ nhớ cục bộ",
    privacyS2Body:
      "Chúng tôi chỉ dùng các cookie thực sự cần thiết cho phiên đăng nhập và để lưu tùy chọn giao diện (ngôn ngữ, chủ đề, độ tương phản). Chúng tôi không dùng cookie quảng cáo hay cookie theo dõi.",
    privacyS3Title: "3. Phân tích không dùng cookie",
    privacyS3Body:
      "Chúng tôi đo lượt truy cập, thời gian trên trang và hiệu suất trang trên website và ứng dụng web di động bằng PostHog EU (Frankfurt am Main, Đức). Địa chỉ trang chỉ được gửi dưới dạng khái quát, đã loại bỏ tham số và token truy cập. PostHog dùng địa chỉ IP và thông tin trình duyệt để tính thống kê lượt truy cập hằng ngày mà không cần cookie. Khi bạn đăng nhập, chúng tôi cũng ghi nhận việc sử dụng các tính năng kèm theo mã người dùng nội bộ và mã không gian làm việc nếu có. Chúng tôi không gửi nội dung hóa đơn hay dữ liệu cá nhân của khách hàng của bạn tới PostHog.",
    privacyS4Title: "4. Liên kết công khai và quyền của bạn",
    privacyS4Body:
      "Liên kết công khai tới chứng từ (/i/:token) không được công bố ở bất cứ đâu, không được công cụ tìm kiếm lập chỉ mục và có thể thu hồi bất cứ lúc nào. Bạn có quyền truy cập, chỉnh sửa, xuất dữ liệu của mình và xóa tài khoản trong mục Tài khoản.",
    privacyS5Title: "5. Liên hệ",
    privacyS5Body:
      "Kvitbit là dự án cá nhân, không có công ty nào đứng sau. Mọi câu hỏi về dữ liệu của bạn và yêu cầu theo GDPR, vui lòng gửi đến địa chỉ",
  },
});

const initImpl = (route: Route, _ctx: PageContext): PageReturn<Model, Message> => ({
  model: { route, kind: route.page },
});

export const init: {
  (_ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const updateImpl = (
  model: Model,
  _message: Message,
  _ctx: PageContext,
): PageReturn<Model, Message> => ({ model });

export const update: {
  (_message: Message, _ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, _message: Message, _ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (model: Model, ctx: PageContext): string => {
  const t = translator(ctx.locale);
  return model.kind === "terms" ? t.t("public.legal.terms") : t.t("public.legal.privacy");
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const privacyContact = (locale: PageContext["locale"]): Markup => (
  <section class="flex flex-col gap-2">
    <h2>{local(locale, "privacyS5Title")}</h2>
    <p class="leading-relaxed text-on-surface-variant">
      {local(locale, "privacyS5Body")} <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
    </p>
  </section>
);

const viewImpl = (model: Model, ctx: PageContext, _send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const heading = model.kind === "terms" ? t.t("public.legal.terms") : t.t("public.legal.privacy");
  const sections =
    model.kind === "terms"
      ? [
          {
            title: local(ctx.locale, "termsS1Title"),
            body: local(ctx.locale, "termsS1Body"),
          },
          {
            title: local(ctx.locale, "termsS2Title"),
            body: local(ctx.locale, "termsS2Body"),
          },
          {
            title: local(ctx.locale, "termsS3Title"),
            body: local(ctx.locale, "termsS3Body"),
          },
        ]
      : [
          {
            title: local(ctx.locale, "privacyS1Title"),
            body: local(ctx.locale, "privacyS1Body"),
          },
          {
            title: local(ctx.locale, "privacyS2Title"),
            body: local(ctx.locale, "privacyS2Body"),
          },
          {
            title: local(ctx.locale, "privacyS3Title"),
            body: local(ctx.locale, "privacyS3Body"),
          },
          {
            title: local(ctx.locale, "privacyS4Title"),
            body: local(ctx.locale, "privacyS4Body"),
          },
        ];

  return (
    <div class="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 pt-7 pb-16">
      <PageHeader
        title={heading}
        subtitle={local(ctx.locale, "updated")}
        headingClass="text-2xl leading-8"
        actions={[
          <LinkButton
            label={local(ctx.locale, "backHome")}
            href={href({ _tag: "Landing" })}
            variant="ghost"
            small={true}
          />,
        ]}
      />
      <Tabs
        label={local(ctx.locale, "navLabel")}
        selected={model.kind}
        items={[
          {
            id: "terms",
            label: t.t("public.legal.terms"),
            href: href({ _tag: "Legal", page: "terms" }),
          },
          {
            id: "privacy",
            label: t.t("public.legal.privacy"),
            href: href({ _tag: "Legal", page: "privacy" }),
          },
        ]}
      />
      <Card>
        <article class="flex flex-col gap-5">
          {[
            <p>{local(ctx.locale, model.kind === "terms" ? "termsIntro" : "privacyIntro")}</p>,
            ...Arr.map(sections, (s) => (
              <section class="flex flex-col gap-2">
                <h2>{s.title}</h2>
                <p class="leading-relaxed text-on-surface-variant">{s.body}</p>
              </section>
            )),
            ...(model.kind === "privacy" ? [privacyContact(ctx.locale)] : []),
          ]}
        </article>
      </Card>
    </div>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);
