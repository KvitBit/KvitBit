/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * Public "About" page. Kvitbit is a personal project with no registered business, so the copy
 * names no company ID, VAT number, or street address.
 */
import * as Arr from "effect/Array";
import { copy } from "../../app/i18n";
import { type PageContext, RouteCases } from "../../app/page";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Card, PageHeader } from "../../ui/kit";
import { GITHUB_ORG_URL, SUPPORT_EMAIL } from "./_shared";

const Route = RouteCases.About;
const Model = Route;
const Message = UiSchema.TaggedEnum({});

const local = copy({
  cs: {
    title: "O projektu Kvitbit",
    subtitle: "Nezávislý osobní projekt pro českou fakturaci.",
    who: "Kvitbit je nezávislý osobní projekt. Nestojí za ním žádná firma, proto tu nenajdete IČO, DIČ ani adresu sídla. Kvitbit vyvíjí a provozuje jeho autor v České republice.",
    what: "Kvitbit vystavuje faktury, zálohové faktury, daňové doklady k přijaté platbě i opravné daňové doklady. Eviduje také náklady, kontakty a platby. Podporuje plátce i neplátce DPH a identifikované osoby, dohledává firmy v registru ARES a na faktury přidává QR Platbu a EPC QR kód.",
    how: "Stejné funkce najdete ve webové aplikaci, v aplikaci pro Android, v REST API a přes MCP z AI asistenta. Kvitbit je zdarma a nemá placené tarify.",
    where:
      "Zdrojový kód a další repozitáře jsou na GitHubu. Dotazy, hlášení chyb a žádosti týkající se vašich údajů posílejte na e-mail níže.",
    linksLabel: "Odkazy",
    github: "Kvitbit na GitHubu",
    contact: "Další možnosti kontaktu",
  },
  en: {
    title: "About Kvitbit",
    subtitle: "An independent personal project for Czech invoicing.",
    who: "Kvitbit is an independent personal project. No company stands behind it: there is no registered business, so this site lists no company ID (IČO), VAT number, or office address. The project is run from the Czech Republic by the person who writes the code.",
    what: "Kvitbit issues invoices, proformas, payment tax documents, and credit notes, and keeps track of expenses, contacts, and payments. It supports VAT payers, non-VAT payers, and identified persons, looks up companies in ARES, and adds QR Platba and EPC QR codes to invoices.",
    how: "The same features are available in the web app, the Android app, the REST API, and through MCP from an AI assistant. Kvitbit is free to use and has no paid plans.",
    where:
      "The source code and other repositories are on GitHub. For questions, bug reports, or requests about your data, write to the email address below.",
    linksLabel: "Links",
    github: "Kvitbit on GitHub",
    contact: "More ways to get in touch",
  },
  pl: {
    title: "O projekcie Kvitbit",
    subtitle: "Niezależny projekt osobisty do fakturowania w Czechach.",
    who: "Kvitbit to niezależny projekt osobisty. Nie stoi za nim żadna firma: nie ma zarejestrowanej działalności, dlatego na tej stronie nie znajdziesz numeru IČO, DIČ ani adresu siedziby. Projekt rozwija i prowadzi w Czechach jego autor.",
    what: "Kvitbit wystawia faktury, faktury proforma, faktury zaliczkowe i faktury korygujące, a także prowadzi ewidencję wydatków, kontaktów i płatności. Obsługuje czynnych podatników VAT, podatników zwolnionych z VAT i osoby zidentyfikowane do celów VAT, wyszukuje firmy w rejestrze ARES i dodaje do faktur kody QR Platba i EPC QR.",
    how: "Te same funkcje znajdziesz w aplikacji internetowej, w aplikacji na Androida, w REST API i przez MCP z poziomu asystenta AI. Kvitbit jest bezpłatny i nie ma płatnych planów.",
    where:
      "Kod źródłowy i inne repozytoria są na GitHubie. Pytania, zgłoszenia błędów i prośby dotyczące Twoich danych wysyłaj na adres e-mail poniżej.",
    linksLabel: "Linki",
    github: "Kvitbit na GitHubie",
    contact: "Inne sposoby kontaktu",
  },
  sk: {
    title: "O projekte Kvitbit",
    subtitle: "Nezávislý osobný projekt pre českú fakturáciu.",
    who: "Kvitbit je nezávislý osobný projekt. Nestojí za ním žiadna firma, preto tu nenájdete IČO, DIČ ani adresu sídla. Kvitbit vyvíja a prevádzkuje jeho autor v Českej republike.",
    what: "Kvitbit vystavuje faktúry, zálohové faktúry, daňové doklady k prijatej platbe aj opravné daňové doklady. Eviduje tiež náklady, kontakty a platby. Podporuje platiteľov aj neplatiteľov DPH a identifikované osoby, vyhľadáva firmy v registri ARES a na faktúry pridáva QR Platbu a EPC QR kód.",
    how: "Rovnaké funkcie nájdete vo webovej aplikácii, v aplikácii pre Android, v REST API a cez MCP z AI asistenta. Kvitbit je zadarmo a nemá platené tarify.",
    where:
      "Zdrojový kód a ďalšie repozitáre sú na GitHube. Otázky, hlásenia chýb a žiadosti týkajúce sa vašich údajov posielajte na e-mail nižšie.",
    linksLabel: "Odkazy",
    github: "Kvitbit na GitHube",
    contact: "Ďalšie možnosti kontaktu",
  },
  uk: {
    title: "Про Kvitbit",
    subtitle: "Незалежний особистий проєкт для виставлення рахунків у Чехії.",
    who: "Kvitbit — незалежний особистий проєкт. За ним не стоїть жодна компанія: зареєстрованого підприємства немає, тому на цьому сайті ви не знайдете IČO, DIČ чи адреси офісу. Проєкт розробляє та підтримує в Чехії його автор.",
    what: "Kvitbit виставляє рахунки-фактури, рахунки-проформи, податкові документи до отриманих платежів і коригувальні податкові документи, а також веде облік витрат, контактів і платежів. Він підтримує платників і неплатників ПДВ та ідентифікованих осіб, шукає компанії в реєстрі ARES і додає до рахунків коди QR Platba та EPC QR.",
    how: "Ті самі функції доступні у вебзастосунку, застосунку для Android, через REST API та через MCP з ШІ-асистента. Kvitbit безкоштовний і не має платних тарифів.",
    where:
      "Вихідний код та інші репозиторії розміщено на GitHub. Запитання, повідомлення про помилки та запити щодо ваших даних надсилайте на email-адресу нижче.",
    linksLabel: "Посилання",
    github: "Kvitbit на GitHub",
    contact: "Інші способи зв’язку",
  },
  vi: {
    title: "Giới thiệu Kvitbit",
    subtitle: "Một dự án cá nhân độc lập cho việc lập hóa đơn tại Séc.",
    who: "Kvitbit là một dự án cá nhân độc lập. Không có công ty nào đứng sau dự án: không có doanh nghiệp đăng ký, vì vậy trang này không ghi mã số doanh nghiệp (IČO), mã số thuế (DIČ) hay địa chỉ văn phòng. Dự án do chính người viết mã vận hành tại Cộng hòa Séc.",
    what: "Kvitbit phát hành hóa đơn, hóa đơn chiếu lệ, chứng từ thuế cho khoản thanh toán và hóa đơn điều chỉnh, đồng thời theo dõi chi phí, liên hệ và các khoản thanh toán. Kvitbit hỗ trợ đối tượng nộp thuế GTGT, người không phải đối tượng nộp thuế GTGT và người được định danh, tra cứu doanh nghiệp trong ARES và thêm mã QR Platba và EPC QR vào hóa đơn.",
    how: "Các tính năng này có trên ứng dụng web, ứng dụng Android, REST API và qua MCP từ trợ lý AI. Kvitbit miễn phí và không có gói trả phí.",
    where:
      "Mã nguồn và các kho mã khác nằm trên GitHub. Nếu có câu hỏi, báo lỗi hoặc yêu cầu liên quan đến dữ liệu của bạn, hãy gửi email đến địa chỉ bên dưới.",
    linksLabel: "Liên kết",
    github: "Kvitbit trên GitHub",
    contact: "Các cách liên hệ khác",
  },
});

const init = (route: typeof Route.Type) => ({ model: route });
const update = (model: typeof Model.Type) => ({ model });
const title = (_model: typeof Model.Type, ctx: PageContext) => local(ctx.locale, "title");

const paragraphs = ["who", "what", "how", "where"] as const;

const view = (_model: typeof Model.Type, ctx: PageContext): Markup => (
  <div class="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 pt-7 pb-16">
    <PageHeader
      title={local(ctx.locale, "title")}
      subtitle={local(ctx.locale, "subtitle")}
      headingClass="text-2xl leading-8"
    />
    <Card>
      <article class="flex flex-col gap-4">
        {Arr.map(paragraphs, (key) => (
          <p class="leading-relaxed">{local(ctx.locale, key)}</p>
        ))}
        <nav aria-label={local(ctx.locale, "linksLabel")}>
          <ul class="list-disc space-y-1 pl-5">
            <li>
              <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
            </li>
            <li>
              <a href={GITHUB_ORG_URL}>{local(ctx.locale, "github")}</a>
            </li>
            <li>
              <a href={href({ _tag: "SiteContact" })}>{local(ctx.locale, "contact")}</a>
            </li>
          </ul>
        </nav>
      </article>
    </Card>
  </div>
);

export const about = { Route, Model, Message, init, update, title, view };
