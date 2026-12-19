/**
 * The shell transport (ui-port-contracts 7.1): KvitbitApi over fetch with the same-origin session
 * cookie, plus the raw `HttpClient` `LocalRemote.site` uses. Only `apps/web/src/local` and the
 * composition roots see it.
 */

import { withIfNoneMatch } from "@kvitbit/local-adapters/remote";
import { type KvitbitApi, layer, sessionCookie } from "@kvitbit/ui-port/api/transport";
import { DEFAULT_LOCALE } from "@kvitbit/ui-port/i18n";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";

const browserOrigin = (): string => {
  const location = globalThis.location;
  return location === undefined || location.origin === "null"
    ? "http://localhost"
    : location.origin;
};

/** The language the page renders in (`ctx.locale`), read per request. */
const currentLanguage = (): string => {
  if (globalThis.document === undefined) return DEFAULT_LOCALE;
  const root = document.querySelector<HTMLElement>(".kb-root")?.lang ?? "";
  if (root !== "") return root;
  const page = document.documentElement.lang;
  return page === "" ? DEFAULT_LOCALE : page;
};

export const ShellTransportLive: Layer.Layer<KvitbitApi | HttpClient.HttpClient> = Layer.suspend(
  () =>
    layer({
      baseUrl: browserOrigin(),
      credentials: sessionCookie,
      acceptLanguage: currentLanguage,
      transformClient: withIfNoneMatch,
    }).pipe(Layer.provideMerge(FetchHttpClient.layer)),
);
