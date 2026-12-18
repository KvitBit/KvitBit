/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * Public "Contact" page (route tag `SiteContact`; `Contact` is the workspace contact record).
 * Kvitbit is a personal project, so it lists one support address and GitHub, with no phone or
 * postal address.
 */
import * as Arr from "effect/Array";
import { copy } from "../../app/i18n";
import { type PageContext, RouteCases } from "../../app/page";
import type { Markup } from "../../ui/html";
import { Card, PageHeader } from "../../ui/kit";
import { GITHUB_ORG_URL, SUPPORT_EMAIL } from "./_shared";

const Route = RouteCases.SiteContact;
const Model = Route;
const Message = UiSchema.TaggedEnum({});

const local = copy({
  cs: {
    title: "Kontakt",
    subtitle: "Kvitbit je osobní projekt, takže vaše zpráva dorazí přímo k autorovi.",
    emailTitle: "E-mail",
    emailBody:
      "Napište mi, pokud máte dotaz ke Kvitbitu, chcete nahlásit chybu, máte potíže s účtem nebo žádáte o přístup ke svým osobním údajům, jejich opravu, export či smazání. Pokud se dotaz týká pracovního prostoru, uveďte jeho název a e-mail, kterým se přihlašujete.",
    safety:
      "Hesla, přístupové klíče ani API klíče e-mailem nikdy neposílejte. Bezpečnostní chyby hlaste soukromě e-mailem, ne ve veřejném issue na GitHubu.",
    githubTitle: "GitHub",
    githubBody: "Zdrojový kód a další repozitáře projektu najdete na GitHubu.",
    limitsTitle: "Co Kvitbit nenabízí",
    limitsBody:
      "Kvitbit nemá telefonní linku, chat ani kancelář. Daňové ani účetní poradenství Kvitbit neposkytuje; s vlastními přiznáními a výkazy se obraťte na daňového poradce.",
  },
  en: {
    title: "Contact",
    subtitle: "Kvitbit is a personal project, so your message reaches the person who builds it.",
    emailTitle: "Email",
    emailBody:
      "Write with questions about Kvitbit, bug reports, account problems, and requests about your personal data, such as access, correction, export, or deletion. If your question concerns a workspace, include its name and the email address you sign in with.",
    safety:
      "Never send passwords, passkeys, or API keys by email. Report security problems privately by email, not in a public GitHub issue.",
    githubTitle: "GitHub",
    githubBody: "The source code and other repositories of the project are on GitHub.",
    limitsTitle: "What Kvitbit does not offer",
    limitsBody:
      "There is no phone line, chat, or office to visit. Kvitbit does not give tax or accounting advice; ask a tax advisor about your own returns and filings.",
  },
  pl: {
    title: "Kontakt",
    subtitle: "Kvitbit to projekt osobisty, więc Twoja wiadomość trafi bezpośrednio do autora.",
    emailTitle: "E-mail",
    emailBody:
      "Napisz, jeśli masz pytanie dotyczące Kvitbit, chcesz zgłosić błąd, masz problem z kontem albo chcesz uzyskać dostęp do swoich danych osobowych, poprawić je, wyeksportować lub usunąć. Jeśli pytanie dotyczy przestrzeni roboczej, podaj jej nazwę i adres e-mail, którym się logujesz.",
    safety:
      "Nigdy nie wysyłaj e-mailem haseł, kluczy dostępu ani kluczy API. Problemy z bezpieczeństwem zgłaszaj prywatnie e-mailem, a nie w publicznym zgłoszeniu (issue) na GitHubie.",
    githubTitle: "GitHub",
    githubBody: "Kod źródłowy i inne repozytoria projektu znajdziesz na GitHubie.",
    limitsTitle: "Czego Kvitbit nie oferuje",
    limitsBody:
      "Nie ma infolinii, czatu ani biura, które można odwiedzić. Kvitbit nie udziela porad podatkowych ani księgowych; w sprawie własnych zeznań i sprawozdań zwróć się do doradcy podatkowego.",
  },
  sk: {
    title: "Kontakt",
    subtitle: "Kvitbit je osobný projekt, takže vaša správa príde priamo k autorovi.",
    emailTitle: "E-mail",
    emailBody:
      "Napíšte mi, ak máte otázku ku Kvitbitu, chcete nahlásiť chybu, máte problém s účtom alebo žiadate o prístup k svojim osobným údajom, ich opravu, export či vymazanie. Ak sa otázka týka pracovného priestoru, uveďte jeho názov a e-mail, ktorým sa prihlasujete.",
    safety:
      "Heslá, prístupové kľúče ani API kľúče nikdy neposielajte e-mailom. Bezpečnostné chyby hláste súkromne e-mailom, nie vo verejnom issue na GitHube.",
    githubTitle: "GitHub",
    githubBody: "Zdrojový kód a ďalšie repozitáre projektu nájdete na GitHube.",
    limitsTitle: "Čo Kvitbit neponúka",
    limitsBody:
      "Kvitbit nemá telefonickú linku, chat ani kanceláriu. Daňové ani účtovné poradenstvo Kvitbit neposkytuje; s vlastnými priznaniami a výkazmi sa obráťte na daňového poradcu.",
  },
  uk: {
    title: "Контакти",
    subtitle:
      "Kvitbit — особистий проєкт, тож ваше повідомлення потрапить безпосередньо до автора.",
    emailTitle: "Email",
    emailBody:
      "Пишіть із запитаннями про Kvitbit, повідомленнями про помилки, проблемами з обліковим записом і запитами щодо ваших персональних даних: доступу, виправлення, експорту чи видалення. Якщо запитання стосується робочого простору, вкажіть його назву та email-адресу, з якою ви входите.",
    safety:
      "Ніколи не надсилайте email-ом паролі, ключі доступу чи ключі API. Про проблеми безпеки повідомляйте приватно email-ом, а не в публічному issue на GitHub.",
    githubTitle: "GitHub",
    githubBody: "Вихідний код та інші репозиторії проєкту розміщено на GitHub.",
    limitsTitle: "Чого Kvitbit не пропонує",
    limitsBody:
      "Немає телефонної лінії, чату чи офісу, куди можна прийти. Kvitbit не надає податкових чи бухгалтерських консультацій; щодо власних декларацій і звітності зверніться до податкового консультанта.",
  },
  vi: {
    title: "Liên hệ",
    subtitle:
      "Kvitbit là một dự án cá nhân, vì vậy tin nhắn của bạn sẽ đến thẳng người phát triển.",
    emailTitle: "Email",
    emailBody:
      "Hãy viết thư nếu bạn có câu hỏi về Kvitbit, muốn báo lỗi, gặp vấn đề với tài khoản hoặc có yêu cầu về dữ liệu cá nhân của mình, chẳng hạn truy cập, chỉnh sửa, xuất hoặc xóa. Nếu câu hỏi liên quan đến một không gian làm việc, hãy ghi tên không gian đó và địa chỉ email bạn dùng để đăng nhập.",
    safety:
      "Đừng bao giờ gửi mật khẩu, khóa truy cập hoặc khóa API qua email. Hãy báo cáo vấn đề bảo mật một cách riêng tư qua email, không đăng trong issue công khai trên GitHub.",
    githubTitle: "GitHub",
    githubBody: "Mã nguồn và các kho mã khác của dự án nằm trên GitHub.",
    limitsTitle: "Những gì Kvitbit không cung cấp",
    limitsBody:
      "Kvitbit không có đường dây điện thoại, kênh chat hay văn phòng tiếp khách. Kvitbit không tư vấn thuế hay kế toán; hãy hỏi chuyên gia tư vấn thuế về tờ khai và báo cáo của riêng bạn.",
  },
});

const init = (route: typeof Route.Type) => ({ model: route });
const update = (model: typeof Model.Type) => ({ model });
const title = (_model: typeof Model.Type, ctx: PageContext) => local(ctx.locale, "title");

type Key = Parameters<typeof local>[1];

const Section = ({
  heading,
  items,
}: {
  readonly heading: string;
  readonly items: ReadonlyArray<Markup>;
}): Markup => (
  <section class="flex flex-col gap-2">
    <h2>{heading}</h2>
    {items}
  </section>
);

const view = (_model: typeof Model.Type, ctx: PageContext): Markup => {
  const text = (key: Key) => local(ctx.locale, key);
  return (
    <div class="mx-auto flex w-full max-w-3xl flex-col gap-5 px-6 pt-7 pb-16">
      <PageHeader
        title={text("title")}
        subtitle={text("subtitle")}
        headingClass="text-2xl leading-8"
      />
      <Card>
        <article class="flex flex-col gap-5">
          <Section
            heading={text("emailTitle")}
            items={[
              <p>
                <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
              </p>,
              ...Arr.map(["emailBody", "safety"] as const, (key) => (
                <p class="leading-relaxed text-on-surface-variant">{text(key)}</p>
              )),
            ]}
          />
          <Section
            heading={text("githubTitle")}
            items={[
              <p>
                <a href={GITHUB_ORG_URL}>{GITHUB_ORG_URL}</a>
              </p>,
              <p class="leading-relaxed text-on-surface-variant">{text("githubBody")}</p>,
            ]}
          />
          <Section
            heading={text("limitsTitle")}
            items={[<p class="leading-relaxed text-on-surface-variant">{text("limitsBody")}</p>]}
          />
        </article>
      </Card>
    </div>
  );
};

export const siteContact = { Route, Model, Message, init, update, title, view };
