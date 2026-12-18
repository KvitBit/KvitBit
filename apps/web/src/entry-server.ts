import { Router } from "@effect/ui";
import { HtmlServer } from "@effect/ui/html";
import { I18n } from "@kvitbit/ui-port";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { RunApi } from "./app/commands";
import type { InitialPageData } from "./app/initial-data";
import {
  defaultPrefs,
  type Locale,
  PREFS_COOKIE,
  type Prefs,
  parsePrefs,
  readCookie,
} from "./app/prefs";
import { BootstrapJson } from "./app/root";
import { BrowserRoutes } from "./app/routing";
import type { SessionState } from "./app/session";
import { RunShell } from "./app/shell-commands";
import { LAST_WORKSPACE_COOKIE, ViewerPreferences } from "./app/viewer-preferences";
import { LocalServer, ShellTransportLive } from "./local";
import { type Flags, makeApp, Navigate } from "./main";

export interface SsrRenderInput {
  readonly path: string;
  readonly today: string;
  readonly cookieHeader?: string | undefined;
  readonly acceptLanguage?: string | undefined;
  readonly session: SessionState;
  readonly lastWorkspace?: string | null | undefined;
  readonly initialData?: InitialPageData | null | undefined;
}

export interface SsrRenderResult {
  readonly html: string;
  readonly head: string;
  readonly hydration: string;
  readonly locale: Locale;
  readonly style: Prefs["style"];
}

const encodeBootstrap = Schema.encodeEffect(BootstrapJson(Schema.Unknown));

const prefsFromHeaders = (
  cookieHeader: string | undefined,
  acceptLanguage: string | undefined,
): Prefs => {
  const fromCookie =
    cookieHeader === undefined ? undefined : readCookie(cookieHeader, PREFS_COOKIE);
  return Option.getOrElse(parsePrefs(fromCookie), () =>
    defaultPrefs(I18n.localeFromAcceptLanguage(acceptLanguage)),
  );
};

const lastWorkspaceFromInput = (input: SsrRenderInput): string | null => {
  if (input.lastWorkspace !== undefined) return input.lastWorkspace;
  if (input.cookieHeader === undefined) return null;
  const fromCookie = readCookie(input.cookieHeader, LAST_WORKSPACE_COOKIE);
  return fromCookie !== undefined && fromCookie !== "" ? fromCookie : null;
};

export const renderSsrEffect = Effect.fn("renderSsr")(function* (input: SsrRenderInput) {
  const prefs = prefsFromHeaders(input.cookieHeader, input.acceptLanguage);
  const lastWorkspace = lastWorkspaceFromInput(input);
  const flags: Flags = {
    path: input.path,
    today: input.today,
    prefs,
    session: input.session,
    lastWorkspace,
    initialData: input.initialData ?? null,
  };
  const router = Router.static({ routes: BrowserRoutes, url: input.path });
  // SSR reads through: no IndexedDB, no outbox, no Web Locks.
  const local = LocalServer.pipe(Layer.provide(ShellTransportLive));
  const viewerPrefs = ViewerPreferences.layer.pipe(Layer.provideMerge(local));
  const layers = Layer.mergeAll(
    RunApi.fromClient,
    RunShell.fromServices,
    Navigate.layer.pipe(Layer.provideMerge(router)),
  ).pipe(Layer.provideMerge(viewerPrefs));
  // Per-request app instance so scoped theme CSS caches never leak across SSR requests.
  const app = makeApp();
  // @effect-diagnostics-next-line strictEffectProvide:off -- SSR application entry point
  const rendered = yield* HtmlServer.renderToHtml(app, flags).pipe(Effect.provide(layers));
  const hydration = yield* Effect.orDie(encodeBootstrap({ flags, state: rendered.state }));
  return {
    html: rendered.html,
    head: rendered.head,
    hydration,
    locale: prefs.locale,
    style: prefs.style,
  };
});

export const renderSsr = (input: SsrRenderInput): Promise<SsrRenderResult> =>
  Effect.runPromise(renderSsrEffect(input));
