/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Component } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import { instanceKey as documentsInstanceKey } from "../page/documents/instance-key";
import { instanceKey as expenseInstanceKey } from "../page/records/expense-instance-key";
import { instanceKey as settingsInstanceKey } from "../page/settings/instance-key";
import type { Markup } from "../ui/html";
import { PageHeader } from "../ui/kit";
import { buttonVariants } from "../ui/styles";
import type { PageServices } from "./api";
import type { RunApi } from "./commands";
import { copy } from "./i18n";
import type { Intent } from "./intent";
import { type Route as AppRoute, definePage, type PageContext } from "./page";
import { RouteSkeleton } from "./route-skeleton";

// Each page loads with its own chunk on first render (SSR waits for it); the client preloads the
// current route's page before hydrating so the server's nodes are adopted, not replaced.
// Settings and Account subscribe to their outbox through LocalStore (ADR-0014).
type PageRequirements = RunApi | PageServices;
type RoutePageComponent = Component.Lazy<PageContext, Intent, PageRequirements>;

const LandingPage: RoutePageComponent = Component.lazy("Landing", () =>
  import("../page/public/landing").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("Landing", { Route, Model, Message, init, update, view, title }),
  ),
);
const DocsPage: RoutePageComponent = Component.lazy("DeveloperDocs", () =>
  import("../page/public/docs").then(({ docs }) => definePage("DeveloperDocs", docs)),
);
const AboutPage: RoutePageComponent = Component.lazy("About", () =>
  import("../page/public/about").then(({ about }) => definePage("About", about)),
);
const SiteContactPage: RoutePageComponent = Component.lazy("SiteContact", () =>
  import("../page/public/contact").then(({ siteContact }) =>
    definePage("SiteContact", siteContact),
  ),
);
const LegalPage: RoutePageComponent = Component.lazy("Legal", () =>
  import("../page/public/legal").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("Legal", { Route, Model, Message, init, update, view, title }),
  ),
);
const AuthPage: RoutePageComponent = Component.lazy("Auth", () =>
  import("../page/public/auth").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("Auth", { Route, Model, Message, init, update, view, title }),
  ),
);
const AndroidPage: RoutePageComponent = Component.lazy("Android", () =>
  import("../page/public/android").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("Android", { Route, Model, Message, init, update, view, title }),
  ),
);
const SharePage: RoutePageComponent = Component.lazy("Share", () =>
  import("../page/public/share").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("Share", { Route, Model, Message, init, update, view, title }),
  ),
);
const ConsentPage: RoutePageComponent = Component.lazy("Consent", () =>
  import("../page/public/consent").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("Consent", { Route, Model, Message, init, update, view, title }),
  ),
);
const CliAuthorizePage: RoutePageComponent = Component.lazy("CliAuthorize", () =>
  import("../page/public/cliAuthorize").then(
    ({ Route, Model, Message, init, update, view, title }) =>
      definePage("CliAuthorize", { Route, Model, Message, init, update, view, title }),
  ),
);
const InvitationPage: RoutePageComponent = Component.lazy("Invitation", () =>
  import("../page/public/invitation").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("Invitation", { Route, Model, Message, init, update, view, title }),
  ),
);
const ErrorPagePage: RoutePageComponent = Component.lazy("ErrorPage", () =>
  import("../page/public/error").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("ErrorPage", { Route, Model, Message, init, update, view, title }),
  ),
);
const OnboardingPage: RoutePageComponent = Component.lazy("Onboarding", () =>
  import("../page/public/onboarding").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("Onboarding", { Route, Model, Message, init, update, view, title }),
  ),
);
const DashboardPage: RoutePageComponent = Component.lazy("Dashboard", () =>
  import("../page/documents/dashboard").then(
    ({ Route, Model, Message, init, update, subscriptions, view, title }) =>
      definePage("Dashboard", { Route, Model, Message, init, update, subscriptions, view, title }),
  ),
);
const DocumentsPage: RoutePageComponent = Component.lazy("Documents", () =>
  import("../page/documents/documents").then(
    ({ Route, Model, Message, init, update, onRouteChange, view, title, cacheSubscriptions }) =>
      definePage("Documents", {
        Route,
        Model,
        Message,
        init,
        update,
        onRouteChange,
        view,
        title,
        subscriptions: cacheSubscriptions,
      }),
  ),
);
const DocumentEditorPage: RoutePageComponent = Component.lazy("DocumentEditor", () =>
  import("../page/documents/editor").then(
    ({ Route, Model, Message, init, update, view, title, subscriptions, cacheSubscriptions }) =>
      definePage("DocumentEditor", {
        Route,
        Model,
        Message,
        init,
        update,
        view,
        title,
        subscriptions: (ctx, model) => [
          ...subscriptions(ctx, model),
          ...cacheSubscriptions(ctx, model),
        ],
      }),
  ),
);
const DocumentDetailPage: RoutePageComponent = Component.lazy("DocumentDetail", () =>
  import("../page/documents/detail").then(
    ({ Route, Model, Message, init, update, subscriptions, view, title }) =>
      definePage("DocumentDetail", {
        Route,
        Model,
        Message,
        init,
        update,
        subscriptions,
        view,
        title,
      }),
  ),
);
const TemplatesPage: RoutePageComponent = Component.lazy("Templates", () =>
  import("../page/documents/templates").then(
    ({ Route, Model, Message, init, update, subscriptions, view, title }) =>
      definePage("Templates", { Route, Model, Message, init, update, subscriptions, view, title }),
  ),
);
const ContactsPage: RoutePageComponent = Component.lazy("Contacts", () =>
  import("../page/records/contacts").then(
    ({ Route, Model, Message, init, update, subscriptions, view, title }) =>
      definePage("Contacts", { Route, Model, Message, init, update, subscriptions, view, title }),
  ),
);
const PriceListPage: RoutePageComponent = Component.lazy("PriceList", () =>
  import("../page/records/price-list").then(
    ({ Route, Model, Message, init, update, subscriptions, view, title }) =>
      definePage("PriceList", { Route, Model, Message, init, update, subscriptions, view, title }),
  ),
);
const ExpensesPage: RoutePageComponent = Component.lazy("Expenses", () =>
  import("../page/records/expenses").then(
    ({ Route, Model, Message, init, update, onRouteChange, subscriptions, view, title }) =>
      definePage("Expenses", {
        Route,
        Model,
        Message,
        init,
        update,
        onRouteChange,
        subscriptions,
        view,
        title,
      }),
  ),
);
const BankMovementsPage: RoutePageComponent = Component.lazy("BankMovements", () =>
  import("../page/records/bank-movements").then(
    ({ Route, Model, Message, init, update, subscriptions, view, title }) =>
      definePage("BankMovements", {
        Route,
        Model,
        Message,
        init,
        update,
        subscriptions,
        view,
        title,
      }),
  ),
);
export const loadReportsPage = () =>
  import("../page/records/reports").then((reports) => definePage("Reports", reports));
const ReportsPage: RoutePageComponent = Component.lazy("Reports", loadReportsPage);
const SettingsPage: RoutePageComponent = Component.lazy("Settings", () =>
  import("../page/settings/settings").then(
    ({ Route, Model, Message, init, update, onRouteChange, view, title, subscriptions }) =>
      definePage("Settings", {
        Route,
        Model,
        Message,
        init,
        update,
        onRouteChange,
        view,
        title,
        subscriptions,
      }),
  ),
);
const AccountPage: RoutePageComponent = Component.lazy("Account", () =>
  import("../page/settings/account").then(({ Route, Model, Message, init, update, view, title }) =>
    definePage("Account", { Route, Model, Message, init, update, view, title }),
  ),
);

const pageOf = (route: AppRoute): RoutePageComponent => {
  switch (route._tag) {
    case "Landing":
      return LandingPage;
    case "DeveloperDocs":
      return DocsPage;
    case "About":
      return AboutPage;
    case "SiteContact":
      return SiteContactPage;
    case "Legal":
      return LegalPage;
    case "SignUp":
    case "SignIn":
    case "CheckEmail":
    case "AuthLink":
    case "ResetPassword":
      return AuthPage;
    case "AndroidDownload":
      return AndroidPage;
    case "Share":
      return SharePage;
    case "McpConsent":
      return ConsentPage;
    case "CliAuthorize":
      return CliAuthorizePage;
    case "Invitation":
      return InvitationPage;
    case "Error":
      return ErrorPagePage;
    case "Onboarding":
      return OnboardingPage;
    case "Dashboard":
      return DashboardPage;
    case "Documents":
      return DocumentsPage;
    case "DocumentNew":
    case "DocumentEdit":
      return DocumentEditorPage;
    case "Document":
      return DocumentDetailPage;
    case "Templates":
    case "TemplateNew":
    case "Template":
      return TemplatesPage;
    case "Contacts":
    case "ContactNew":
    case "Contact":
      return ContactsPage;
    case "PriceList":
      return PriceListPage;
    case "Expenses":
    case "ExpenseCapture":
    case "ExpenseNew":
    case "Expense":
      return ExpensesPage;
    case "BankMovements":
    case "BankMovement":
      return BankMovementsPage;
    case "Reports":
      return ReportsPage;
    case "Settings":
    case "More":
      return SettingsPage;
    case "Account":
      return AccountPage;
  }
};

/** Loads the page module for `route`; resolves once it is ready to render without a fallback. */
export const preloadRoutePage = (route: AppRoute): Promise<void> => pageOf(route).preload();

interface RoutePageOptions<Message> {
  readonly props: PageContext;
  readonly key: string;
  readonly onEmit: (intent: Intent) => Message;
  readonly fallback: (result: Component.Lazy.Result) => Markup;
}

const local = copy({
  cs: {
    failedTitle: "Stránku se nepodařilo načíst",
    failedBody: "Spojení se možná přerušilo nebo vyšla nová verze Kvitbitu.",
    reload: "Načíst znovu",
  },
  en: {
    failedTitle: "This page didn't load",
    failedBody: "The connection may have dropped, or a new version of Kvitbit was released.",
    reload: "Reload",
  },
  pl: {
    failedTitle: "Nie udało się wczytać tej strony",
    failedBody:
      "Połączenie mogło zostać przerwane albo pojawiła się nowa wersja aplikacji Kvitbit.",
    reload: "Wczytaj ponownie",
  },
  sk: {
    failedTitle: "Stránku sa nepodarilo načítať",
    failedBody: "Spojenie sa možno prerušilo alebo vyšla nová verzia Kvitbitu.",
    reload: "Načítať znova",
  },
  uk: {
    failedTitle: "Не вдалося завантажити сторінку",
    failedBody: "Можливо, з’єднання перервалося або вийшла нова версія Kvitbit.",
    reload: "Перезавантажити",
  },
  vi: {
    failedTitle: "Không tải được trang này",
    failedBody: "Có thể kết nối đã bị gián đoạn hoặc Kvitbit vừa phát hành phiên bản mới.",
    reload: "Tải lại",
  },
});

// BrowserRouter intercepts same-path links. Target the top document so a failed module
// can load again, including under a different filename after a deployment.
const PageLoadFailed = ({ ctx, path }: { readonly ctx: PageContext; readonly path: string }) => (
  <PageHeader
    title={local(ctx.locale, "failedTitle")}
    subtitle={local(ctx.locale, "failedBody")}
    actions={[
      <a class={buttonVariants({ variant: "secondary" })} href={path} {...{ target: "_top" }}>
        {local(ctx.locale, "reload")}
      </a>,
    ]}
  />
);

// Erases the page's message type to `Action`, as a JSX component call does (effect-ui-jsx
// `comp`); JSX has no form for a lazy component, so the route switch calls it directly.
function renderPage<Message>(
  page: RoutePageComponent,
  handle: Html.H<Message>,
  options: RoutePageOptions<Message>,
): Markup<PageRequirements>;
function renderPage(
  page: RoutePageComponent,
  handle: Html.H<Action>,
  options: RoutePageOptions<Action>,
): Markup<PageRequirements> {
  return page(handle, options);
}

// A palette refresh remounts only pages that show data without holding input; a form (an
// editor, a capture, Settings, Account) would lose what the user typed.
const READ_ONLY: ReadonlySet<AppRoute["_tag"]> = new Set([
  "Dashboard",
  "Documents",
  "Document",
  "Templates",
  "Expenses",
  "BankMovements",
  "Contacts",
  "PriceList",
  "Reports",
]);

export const refreshable = (route: AppRoute): boolean =>
  READ_ONLY.has(route._tag) || (route._tag === "Contact" && route.mode === "view");

// Settings, Documents, and Expense edit keep their model across some path changes; others remount.
const keyOf = (ctx: PageContext, path: string): string => {
  switch (ctx.route._tag) {
    case "Settings":
      return settingsInstanceKey(ctx);
    case "Documents":
      return documentsInstanceKey(ctx);
    case "ExpenseNew":
    case "Expense":
      return expenseInstanceKey(ctx);
    default:
      return path;
  }
};

export const RoutePage = <Message,>({
  ctx,
  handle,
  path,
  refresh = 0,
  onIntent,
}: {
  readonly ctx: PageContext;
  readonly handle: Html.H<Message>;
  readonly path: string;
  /** Bumped by the shell after a palette command changed data: the page remounts and reloads. */
  readonly refresh?: number;
  readonly onIntent: (intent: Intent) => Message;
}): Markup<PageRequirements> =>
  renderPage(pageOf(ctx.route), handle, {
    props: ctx,
    key:
      refresh === 0 || !refreshable(ctx.route)
        ? keyOf(ctx, path)
        : `${keyOf(ctx, path)}#${refresh}`,
    onEmit: onIntent,
    fallback: (result) =>
      result._tag === "Failure" ? (
        <PageLoadFailed ctx={ctx} path={path} />
      ) : (
        <RouteSkeleton ctx={ctx} />
      ),
  });
