/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
/**
 * Shell chrome (screen 06). Public and account routes get the public header and footer; workspace
 * routes get the desktop sidebar with the workspace switcher, a top bar, and the mobile M3
 * navigation bar. The theme stylesheet is rendered here (app/theme.tsx).
 */
import { WorkspaceSlug } from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { Lockup, Mark } from "../ui/brand";
import type { Markup } from "../ui/html";
import { Icon, type IconName } from "../ui/icons";
import { ActionButton, Banner, Button, LinkButton } from "../ui/kit";
import {
  SyncToasts,
  UiButton,
  UiMenu,
  UiMenuContent,
  UiMenuItem,
  UiMenuSeparator,
  UiMenuTrigger,
  UiToastRegion,
} from "../ui/sdk";
import { buttonVariants, cn, ui } from "../ui/styles";
import type { Failure } from "./api";
import { copy, type Translator, textOf, translator } from "./i18n";
import type { Intent } from "./intent";
import { NotificationBell, SystemNoticeBar } from "./notifications-view";
import type { PageContext } from "./page";
import { RoutePage } from "./pages";
import { PaletteDialog, PaletteTrigger } from "./palette/view";
import { CompactPrefs } from "./prefs-controls";
import { Message, type Model } from "./root";
import { RouteSkeleton } from "./route-skeleton";
import { defaultReportRoute, href, signedInHome } from "./routing";
import {
  composePageSlot,
  composePublicFrame,
  composeShellRoot,
  composeWorkspaceFrame,
  type ShellMarkup,
} from "./shell-frame";
import { SignOutConsent, SyncIndicator } from "./sync-view";
import { type ThemeCssCache, ThemeStyle } from "./theme";

const text = copy({
  cs: {
    signIn: "Přihlásit se",
    signUp: "Začít zdarma",
    signOut: "Odhlásit se",
    account: "Účet",
    terms: "Obchodní podmínky",
    privacy: "Ochrana osobních údajů",
    android: "Aplikace pro Android",
    developers: "Pro vývojáře",
    about: "O projektu",
    contact: "Kontakt",
    rights: "© {year} Kvitbit",
    mainNav: "Hlavní navigace",
    dismiss: "Zavřít",
    notifications: "Oznámení",
    breadcrumbs: "Drobečková navigace",
  },
  en: {
    signIn: "Sign in",
    signUp: "Start for free",
    signOut: "Sign out",
    account: "Account",
    terms: "Terms of service",
    privacy: "Privacy policy",
    android: "Android app",
    developers: "Developers",
    about: "About",
    contact: "Contact",
    rights: "© {year} Kvitbit",
    mainNav: "Main navigation",
    dismiss: "Dismiss",
    notifications: "Notifications",
    breadcrumbs: "Breadcrumb",
  },
  pl: {
    signIn: "Zaloguj się",
    signUp: "Zacznij za darmo",
    signOut: "Wyloguj się",
    account: "Konto",
    terms: "Regulamin",
    privacy: "Polityka prywatności",
    android: "Aplikacja na Androida",
    developers: "Dla deweloperów",
    about: "O projekcie",
    contact: "Kontakt",
    rights: "© {year} Kvitbit",
    mainNav: "Główna nawigacja",
    dismiss: "Zamknij",
    notifications: "Powiadomienia",
    breadcrumbs: "Ścieżka nawigacji",
  },
  sk: {
    signIn: "Prihlásiť sa",
    signUp: "Začať zadarmo",
    signOut: "Odhlásiť sa",
    account: "Účet",
    terms: "Obchodné podmienky",
    privacy: "Ochrana osobných údajov",
    android: "Aplikácia pre Android",
    developers: "Pre vývojárov",
    about: "O projekte",
    contact: "Kontakt",
    rights: "© {year} Kvitbit",
    mainNav: "Hlavná navigácia",
    dismiss: "Zavrieť",
    notifications: "Oznámenia",
    breadcrumbs: "Navigačná cesta",
  },
  uk: {
    signIn: "Увійти",
    signUp: "Почати безкоштовно",
    signOut: "Вийти",
    account: "Обліковий запис",
    terms: "Умови використання",
    privacy: "Політика конфіденційності",
    android: "Застосунок для Android",
    developers: "Для розробників",
    about: "Про проєкт",
    contact: "Контакти",
    rights: "© {year} Kvitbit",
    mainNav: "Головна навігація",
    dismiss: "Закрити",
    notifications: "Сповіщення",
    breadcrumbs: "Навігаційний ланцюжок",
  },
  vi: {
    signIn: "Đăng nhập",
    signUp: "Bắt đầu miễn phí",
    signOut: "Đăng xuất",
    account: "Tài khoản",
    terms: "Điều khoản dịch vụ",
    privacy: "Chính sách quyền riêng tư",
    android: "Ứng dụng Android",
    developers: "Dành cho nhà phát triển",
    about: "Giới thiệu",
    contact: "Liên hệ",
    rights: "© {year} Kvitbit",
    mainNav: "Điều hướng chính",
    dismiss: "Đóng",
    notifications: "Thông báo",
    breadcrumbs: "Đường dẫn điều hướng",
  },
});

const tr = (ctx: PageContext): Translator => translator(ctx.locale);

const NAV_ICON: Readonly<Record<ViewModels.NavSection, IconName>> = {
  dashboard: "dashboard",
  documents: "documents",
  templates: "templates",
  expenses: "expenses",
  bankMovements: "bankMovements",
  contacts: "contacts",
  priceList: "priceList",
  reports: "reports",
  settings: "settings",
  more: "more",
};

const sectionHref = (section: ViewModels.NavSection, ws: string, ctx: PageContext): string =>
  Option.match(ViewModels.sectionRoute(section, WorkspaceSlug.make(ws), ctx.route), {
    onNone: () => href(defaultReportRoute(ws, Number(Str.slice(0, 4)(ctx.today)))),
    onSome: href,
  });

const NavItem = ({
  ctx,
  ws,
  section,
  platform,
}: {
  readonly ctx: PageContext;
  readonly ws: string;
  readonly section: ViewModels.NavSection;
  readonly platform: "web" | "mobile";
}): Markup => {
  const active = Option.getOrUndefined(ViewModels.activeSection(ctx.route, platform));
  return (
    <a
      class={platform === "mobile" ? ui.navItemMobile : ui.navItem}
      href={sectionHref(section, ws, ctx)}
      aria-current={active === section ? "page" : undefined}
    >
      <Icon name={NAV_ICON[section]} />
      <span>{tr(ctx).t(ViewModels.navLabelKey(section))}</span>
    </a>
  );
};

const crumbLabel = (ctx: PageContext, crumb: ViewModels.Crumb): string =>
  Option.match(crumb.label, {
    onNone: () => ctx.workspace?.name ?? "",
    onSome: (label) => textOf(tr(ctx), label),
  });

/** Narrow top bars keep the parent and the current page; the Workspace sits in the switcher. */
const Breadcrumbs = ({ ctx }: { readonly ctx: PageContext }): Markup => {
  const crumbs = ViewModels.breadcrumbs(ctx.route);
  return (
    <nav class="min-w-0" aria-label={text(ctx.locale, "breadcrumbs")} data-slot="breadcrumbs">
      <ol class="flex min-w-0 items-center gap-1.5 text-sm">
        {Arr.map(crumbs, (crumb, index) => {
          const label = crumbLabel(ctx, crumb);
          const early = index < crumbs.length - 2;
          return (
            <li
              class={cn(
                "flex min-w-0 items-center gap-1.5",
                early ? "hidden @panel:flex" : undefined,
              )}
            >
              {index > 0 && (
                <span class="flex-none text-on-surface-variant" aria-hidden="true">
                  /
                </span>
              )}
              {Option.match(crumb.route, {
                onNone: () => (
                  <strong class="truncate" aria-current="page">
                    {label}
                  </strong>
                ),
                onSome: (route) => (
                  <a
                    class="grid min-h-11 min-w-11 items-center text-on-surface-variant no-underline hover:text-on-surface hover:underline md:min-h-8 md:min-w-8"
                    href={href(route)}
                  >
                    <span class="truncate">{label}</span>
                  </a>
                ),
              })}
            </li>
          );
        })}
      </ol>
    </nav>
  );
};

interface ChromeProps {
  readonly model: Model;
  readonly ctx: PageContext;
  readonly send: Send<Message>;
}

const workspaceMenuItem = (
  ctx: PageContext,
  w: { readonly slug: WorkspaceSlug; readonly name: string },
  active: boolean,
): Markup => (
  <UiMenuItem key={w.slug} value={w.slug} label={w.name} as-child>
    <a
      class={ui.menuItem}
      href={href(ViewModels.switchWorkspace(ctx.route, w.slug))}
      aria-current={active ? "true" : undefined}
    >
      <span class="flex-1">{w.name}</span>
      {active && <Icon name="check" />}
    </a>
  </UiMenuItem>
);

const Switcher = ({ model, ctx, send }: ChromeProps): Markup => {
  const current = ctx.workspace ?? undefined;
  const workspaces = model.session._tag === "SignedIn" ? model.session.workspaces : [];
  const workspaceItems = Arr.map(workspaces, (workspace) =>
    workspaceMenuItem(ctx, workspace, workspace.slug === current?.slug),
  );
  return (
    <UiMenu
      class="relative block"
      open={model.switcherOpen}
      onOpenchange={({ value }: { readonly value: boolean }) => {
        if (value === model.switcherOpen) return;
        return send(value ? Message.ToggledSwitcher() : Message.ClosedSwitcher());
      }}
    >
      <UiMenuTrigger>
        <ActionButton
          look="menuTrigger"
          aria-expanded={String(model.switcherOpen)}
          aria-haspopup="menu"
          data-testid="workspace-switcher"
        >
          <span class="flex flex-col gap-0">
            <span class={cn(ui.small, ui.muted)}>
              {tr(ctx).t("shell.workspaceSwitcher.current")}
            </span>
            <strong>{current?.name ?? "…"}</strong>
          </span>
          <span class="inline-flex flex-none items-center text-on-surface-variant">
            <Icon name="chevron" />
          </span>
        </ActionButton>
      </UiMenuTrigger>
      <UiMenuContent
        use={(builder) =>
          builder
            .class(
              cn(
                "max-h-[var(--available-height,360px)] min-w-[var(--anchor-width,224px)] overflow-auto rounded-control border border-outline-variant bg-surface-container-lowest p-1 text-on-surface shadow-[0_8px_24px_-12px_color-mix(in_srgb,var(--md-sys-color-shadow)_40%,transparent)]",
                ui.popupMotion,
              ),
            )
            .attr("side", "bottom")
            .attr("align", "start")
            .attr("side-offset", "4")
            .attr("hidden", "")
        }
      >
        {workspaceItems}
        <UiMenuSeparator class={ui.divider} />
        <UiMenuItem
          use={(builder) => builder.label(tr(ctx).t("shell.workspaceSwitcher.create"))}
          value="create-workspace"
          as-child
        >
          <a
            class={ui.menuItem}
            data-testid="workspace-switcher-create"
            href={href({ _tag: "Onboarding" })}
          >
            <Icon name="plus" />
            {tr(ctx).t("shell.workspaceSwitcher.create")}
          </a>
        </UiMenuItem>
      </UiMenuContent>
    </UiMenu>
  );
};

const ToastRegion = ({
  model,
  locale,
  send,
  aboveNav,
}: {
  readonly model: Model;
  readonly locale: PageContext["locale"];
  readonly send: Send<Message>;
  /** Workspace chrome shows the bottom nav below 901px; toasts must clear it. */
  readonly aboveNav: boolean;
}): Markup => (
  <UiToastRegion
    use={(builder) =>
      builder
        .class(
          "fixed right-[max(1rem,var(--kb-inset-right))] bottom-[max(1rem,var(--kb-inset-bottom))] z-[60] flex max-w-[min(420px,calc(100vw-max(1rem,var(--kb-inset-left))-max(1rem,var(--kb-inset-right))))] flex-col gap-2 [&_[data-slot=toast]]:flex [&_[data-slot=toast]]:items-center [&_[data-slot=toast]]:justify-between [&_[data-slot=toast]]:gap-3 [&_[data-slot=toast]]:rounded-control [&_[data-slot=toast]]:bg-inverse-surface [&_[data-slot=toast]]:px-3.5 [&_[data-slot=toast]]:py-2.5 [&_[data-slot=toast]]:text-sm [&_[data-slot=toast]]:text-inverse-on-surface [&_[data-slot=toast]]:shadow-[0_8px_24px_-12px_color-mix(in_srgb,var(--md-sys-color-shadow)_40%,transparent)] [&_[data-slot=toast]]:transition-[opacity,translate] [&_[data-slot=toast]]:duration-[var(--kb-motion-duration-toast-enter)] [&_[data-slot=toast]]:ease-[var(--kb-motion-ease-standard-decelerate)] [&_[data-slot=toast][data-ending-style]]:duration-[var(--kb-motion-duration-exit)] [&_[data-slot=toast][data-ending-style]]:ease-[var(--kb-motion-ease-standard-accelerate)] [&_[data-slot=toast][data-starting-style]]:opacity-0 [&_[data-slot=toast][data-ending-style]]:opacity-0 motion-safe:[&_[data-slot=toast][data-starting-style]]:translate-y-2 motion-safe:[&_[data-slot=toast][data-ending-style]]:translate-y-2 motion-reduce:[&_[data-slot=toast]]:duration-[var(--kb-motion-duration-micro)] motion-reduce:[&_[data-slot=toast][data-ending-style]]:duration-[var(--kb-motion-duration-exit-quick)] [&_[data-slot=toast][data-type=error]]:bg-error [&_[data-slot=toast][data-type=error]]:text-on-error [&_[data-slot=toast-close]]:cursor-pointer [&_[data-slot=toast-close]]:rounded-control [&_[data-slot=toast-close]]:border-0 [&_[data-slot=toast-close]]:bg-transparent [&_[data-slot=toast-close]]:px-1.5 [&_[data-slot=toast-close]]:py-0.5 [&_[data-slot=toast-close]]:text-xs [&_[data-slot=toast-close]]:text-inherit [&_[data-slot=toast-close]]:opacity-85 hover:[&_[data-slot=toast-close]]:opacity-100 data-[above-nav=true]:max-nav:bottom-[calc(4.75rem+var(--kb-inset-bottom))]",
        )
        .attr("data-above-nav", String(aboveNav))
        .attr("side", "bottom")
        .attr("align", "end")
        .onMount(
          SyncToasts({
            toasts: model.toasts,
            dismissLabel: text(locale, "dismiss"),
          }).pipe(Mount.map((id) => send(Message.DismissedToast({ id })))),
        )
    }
    maxVisible={3}
    aria-label={text(locale, "notifications")}
  />
);

const SessionFailureBanner = ({
  ctx,
  failure,
  send,
}: {
  readonly ctx: PageContext;
  readonly failure: Failure;
  readonly send: Send<Message>;
}): Markup => (
  <div class="mx-auto flex w-full max-w-7xl flex-col gap-3 px-4 pt-4 pb-2 @3xl:px-7 @3xl:pt-6">
    <Banner
      tone={failure.tag === "RateLimited" ? "warning" : "error"}
      text={textOf(tr(ctx), failure.text)}
      action={
        <Button
          {...{
            label: tr(ctx).t("common.action.retry"),
            onClick: send(Message.ClickedRetrySession()),
            small: true,
          }}
        />
      }
    />
  </div>
);

const inlineSessionFailure = (model: Model): Failure | null =>
  model.sessionNotice ??
  (model.session._tag === "Unavailable" && model.session.failure.tag === "RateLimited"
    ? model.session.failure
    : null);

const PageOrSplash = ({
  model,
  ctx,
  send,
  handle,
}: ChromeProps & { readonly handle: Html.H<Message> }): ShellMarkup => {
  if (
    !model.waitingForSession &&
    model.pendingNav !== null &&
    model.session._tag === "Unavailable"
  ) {
    return <SessionFailureBanner ctx={ctx} failure={model.session.failure} send={send} />;
  }
  if (model.waitingForSession) return <RouteSkeleton ctx={ctx} />;
  const notice = inlineSessionFailure(model);
  const page = RoutePage({
    handle,
    ctx,
    path: model.path,
    refresh: model.pageRefresh,
    onIntent: (intent: Intent) => Message.PageIntent({ path: model.path, intent }),
  });
  // Keep the page in the same slot when a background refresh adds or clears a notice.
  return composePageSlot({
    notice: notice !== null && <SessionFailureBanner ctx={ctx} failure={notice} send={send} />,
    page,
  });
};

/** Share links take the shortcut only; signed-in pages get the labelled trigger. */
const publicTrigger = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
): ReadonlyArray<Markup> =>
  ctx.route._tag === "Share"
    ? []
    : [
        <PaletteTrigger
          locale={ctx.locale}
          send={send}
          look={model.session._tag === "SignedIn" ? "compact" : "subtle"}
        />,
      ];

const PublicChrome = ({
  model,
  ctx,
  main,
  send,
}: ChromeProps & { readonly main: ShellMarkup }): ShellMarkup => {
  const signedIn = model.session._tag === "SignedIn";
  const home =
    model.session._tag === "SignedIn"
      ? href(signedInHome(model.session.workspaces, model.lastWorkspace))
      : "/";
  return composePublicFrame({
    header: (
      <header class="@container sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-outline-variant bg-[color-mix(in_srgb,var(--md-sys-color-surface)_92%,transparent)] [--kb-gutter:0.75rem] px-safe pt-[calc(0.75rem+var(--kb-inset-top))] pb-3 backdrop-blur-sm @compact:gap-3 @compact:[--kb-gutter:1rem] @3xl:[--kb-gutter:1.75rem] @3xl:pt-[calc(0.875rem+var(--kb-inset-top))] @3xl:pb-3.5">
        <a
          class="inline-flex min-h-11 min-w-11 shrink-0 items-center md:min-h-9 md:min-w-9"
          href={home}
          aria-label="Kvitbit"
        >
          <span class="inline-flex @brand:hidden" data-slot="brand-mark">
            <Mark size={22} />
          </span>
          <span class="hidden @brand:inline-flex" data-slot="brand-lockup">
            <Lockup layout="horizontal" height={22} />
          </span>
        </a>
        <div class="flex min-w-0 flex-wrap items-center justify-end gap-1.5 @compact:gap-2">
          {[
            ...publicTrigger(model, ctx, send),
            <CompactPrefs
              prefs={ctx.prefs}
              onChange={(prefs) => send(Message.ChangedPrefs({ prefs }))}
            />,
            ...(signedIn
              ? [
                  <SyncIndicator model={model} ctx={ctx} send={send} />,
                  <NotificationBell model={model} ctx={ctx} send={send} />,
                  <UiButton>
                    <a
                      class={cn(
                        buttonVariants({ variant: "ghost", size: "small" }),
                        "px-2 @xl:px-2.5",
                      )}
                      data-variant="ghost"
                      href={href({ _tag: "Account", tab: "profile" })}
                      aria-label={text(ctx.locale, "account")}
                    >
                      <Icon name="user" />
                      <span class="hidden @xl:inline">{text(ctx.locale, "account")}</span>
                    </a>
                  </UiButton>,
                  <Button
                    {...{
                      label: text(ctx.locale, "signOut"),
                      onClick: send(Message.ClickedSignOut()),
                      small: true,
                    }}
                  />,
                ]
              : [
                  <LinkButton
                    {...{
                      label: text(ctx.locale, "signIn"),
                      href: href({ _tag: "SignIn" }),
                      variant: "ghost",
                      small: true,
                    }}
                  />,
                  <LinkButton
                    {...{
                      label: text(ctx.locale, "signUp"),
                      href: href({ _tag: "SignUp" }),
                      variant: "primary",
                      small: true,
                    }}
                  />,
                ]),
          ]}
        </div>
      </header>
    ),
    main,
    footer: (
      <footer
        class={
          "flex flex-wrap justify-between gap-4 border-t border-outline-variant [--kb-gutter:1rem] px-safe pt-3 pb-[calc(0.75rem+var(--kb-inset-bottom))] text-xs text-on-surface-variant @3xl:[--kb-gutter:1.75rem] @3xl:pt-5 @3xl:pb-[calc(1.25rem+var(--kb-inset-bottom))] [&_a]:text-inherit"
        }
      >
        <span class={ui.row}>
          <Mark size={16} />
          {text(ctx.locale, "rights", { year: Number(Str.slice(0, 4)(ctx.today)) })}
        </span>
        <nav
          class={cn(
            ui.row,
            "[&_a]:inline-flex [&_a]:min-h-11 [&_a]:min-w-11 [&_a]:items-center md:[&_a]:min-h-8 md:[&_a]:min-w-8",
          )}
          aria-label="Legal"
        >
          <a href={href({ _tag: "About" })}>{text(ctx.locale, "about")}</a>
          <a href={href({ _tag: "SiteContact" })}>{text(ctx.locale, "contact")}</a>
          <a href={href({ _tag: "Legal", page: "terms" })}>{text(ctx.locale, "terms")}</a>
          <a href={href({ _tag: "Legal", page: "privacy" })}>{text(ctx.locale, "privacy")}</a>
          <a href={href({ _tag: "DeveloperDocs", page: "developers" })}>
            {text(ctx.locale, "developers")}
          </a>
          <a href={href({ _tag: "DeveloperDocs", page: "api" })}>REST API</a>
          <a href={href({ _tag: "AndroidDownload" })}>{text(ctx.locale, "android")}</a>
          {/* @effect/ui types omit target and rel; the spread passes them through. */}
          <a
            href="https://github.com/KvitBit"
            {...{ target: "_blank", rel: "noopener noreferrer" }}
          >
            GitHub
          </a>
        </nav>
      </footer>
    ),
  });
};

const WorkspaceChrome = ({
  model,
  ctx,
  ws,
  main,
  send,
}: ChromeProps & { readonly ws: string; readonly main: ShellMarkup }): ShellMarkup =>
  composeWorkspaceFrame({
    sidebar: (
      <aside
        class="sticky top-0 hidden h-dvh flex-col gap-1 overflow-y-auto border-r border-outline-variant bg-surface-container-low pt-[calc(0.875rem+var(--kb-inset-top))] pr-3 pb-[calc(0.875rem+var(--kb-inset-bottom))] pl-[calc(0.75rem+var(--kb-inset-left))] nav:flex"
        data-slot="sidebar"
      >
        <div class="px-2 pt-1 pb-3">
          <a href={href({ _tag: "Dashboard", ws: WorkspaceSlug.make(ws) })} aria-label="Kvitbit">
            <Lockup layout="horizontal" height={20} />
          </a>
        </div>
        <Switcher send={send} model={model} ctx={ctx} />
        <nav class="flex flex-col gap-0.5" aria-label={text(ctx.locale, "mainNav")}>
          {Arr.map(ViewModels.WEB_NAV, (section) => (
            <NavItem ctx={ctx} ws={ws} section={section} platform="web" />
          ))}
        </nav>
        <div class="mt-auto flex flex-col gap-2 border-t border-outline-variant pt-3">
          <a class={ui.navItem} href={href({ _tag: "Account", tab: "profile" })}>
            <Icon name="user" />
            {model.session._tag === "SignedIn"
              ? model.session.user.name
              : text(ctx.locale, "account")}
          </a>
          <UiButton use={(builder) => builder.on("action", send(Message.ClickedSignOut()))}>
            <ActionButton look="nav">
              <Icon name="logout" />
              {text(ctx.locale, "signOut")}
            </ActionButton>
          </UiButton>
        </div>
      </aside>
    ),
    header: (
      <header class="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-outline-variant bg-[color-mix(in_srgb,var(--md-sys-color-surface)_92%,transparent)] [--kb-gutter:1rem] px-safe pt-[calc(0.625rem+var(--kb-inset-top))] pb-2.5 backdrop-blur-sm @3xl:[--kb-gutter:1.75rem]">
        <span class="flex min-w-0 items-center gap-2.5">
          <span class="inline-flex flex-none nav:hidden">
            <Mark size={22} />
          </span>
          <Breadcrumbs ctx={ctx} />
        </span>
        <span class="flex items-center gap-1.5">
          <PaletteTrigger locale={ctx.locale} send={send} look="compact" />
          <SyncIndicator model={model} ctx={ctx} send={send} />
          <NotificationBell model={model} ctx={ctx} send={send} />
          <CompactPrefs
            prefs={ctx.prefs}
            onChange={(prefs) => send(Message.ChangedPrefs({ prefs }))}
          />
        </span>
      </header>
    ),
    main,
    bottomNav: (
      <nav
        class="sticky bottom-0 z-25 grid grid-cols-4 border-t border-outline-variant bg-surface-container pt-1.5 pr-[calc(0.25rem+var(--kb-inset-right))] pb-[calc(6px+var(--kb-inset-bottom))] pl-[calc(0.25rem+var(--kb-inset-left))] nav:hidden"
        data-slot="bottom-nav"
        aria-label={text(ctx.locale, "mainNav")}
      >
        {Arr.map(ViewModels.MOBILE_NAV, (section) => (
          <NavItem ctx={ctx} ws={ws} section={section} platform="mobile" />
        ))}
      </nav>
    ),
  });

export const Shell = ({
  model,
  ctx,
  send,
  handle,
  themeCache,
}: ChromeProps & {
  readonly handle: Html.H<Message>;
  readonly themeCache?: ThemeCssCache;
}): ShellMarkup => {
  const main = PageOrSplash({ handle, send, model, ctx });
  const chrome =
    "ws" in ctx.route
      ? WorkspaceChrome({ send, model, ctx, ws: ctx.route.ws, main })
      : PublicChrome({ send, model, ctx, main });
  return composeShellRoot({
    prefs: ctx.prefs,
    theme: <ThemeStyle prefs={ctx.prefs} cache={themeCache} />,
    skipLink: (
      <a class="sr-only" href="#main">
        {tr(ctx).t("shell.skipToContent")}
      </a>
    ),
    systemNotice: model.session._tag === "SignedIn" && (
      <SystemNoticeBar model={model} ctx={ctx} send={send} />
    ),
    signOutConsent: <SignOutConsent model={model} ctx={ctx} send={send} />,
    chrome,
    palette: <PaletteDialog model={model} send={send} />,
    toasts: (
      <ToastRegion send={send} model={model} locale={ctx.locale} aboveNav={"ws" in ctx.route} />
    ),
  });
};
