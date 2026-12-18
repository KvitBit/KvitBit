/**
 * `LocalRemote` over the typed client and the raw `HttpClient` (ADR-0014): the server as the local
 * store sees it. Transport types stay inside `@kvitbit/local-adapters`.
 */

import { toUiError } from "@kvitbit/ui-port/api";
import { KvitbitApi, subscribeChangesWith } from "@kvitbit/ui-port/api/transport";
import { LocalRemote, onlineClient } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { changesWith, getWith, listWith } from "./reads";
import { makeSend } from "./send";
import { makeSite, SiteOrigin } from "./site";

export { changesWith, GETS, getWith, LISTS, listWith } from "./reads";
export { replyOf } from "./reply";
export { makeSend, SENDERS } from "./send";
export { makeSite, SiteOrigin } from "./site";
export { IfNoneMatch, withIfNoneMatch } from "./wire";

export interface LocalRemoteOptions {
  /** Custom streaming `fetch` (e.g., Expo's streaming fetch on native mobile). */
  readonly streamFetch?: Effect.Effect<typeof globalThis.fetch>;
}

/** `LocalRemote` over `KvitbitApi` and `HttpClient`. */
export const LocalRemoteLive = (
  options?: LocalRemoteOptions,
): Layer.Layer<LocalRemote, never, KvitbitApi | HttpClient.HttpClient> =>
  Layer.effect(LocalRemote)(
    Effect.gen(function* () {
      const api = yield* KvitbitApi;
      const http = yield* HttpClient.HttpClient;
      const origin = yield* SiteOrigin;
      const subscribe = subscribeChangesWith(api);
      const streamFetch = options?.streamFetch;
      return LocalRemote.of({
        send: makeSend(api),
        lookups: Effect.fn("LocalRemote.lookups")(function* (workspaceId, query) {
          return yield* api.sync
            .lookups({ params: { workspaceId }, query })
            .pipe(Effect.mapError(toUiError));
        }),
        preferences: Effect.suspend(() => api.me.getPreferences()).pipe(Effect.mapError(toUiError)),
        list: listWith(api),
        get: getWith(api),
        changes: changesWith(api),
        subscribeChanges:
          streamFetch === undefined
            ? subscribe
            : (workspaceId, cursor) =>
                subscribe(workspaceId, cursor).pipe(
                  Stream.provideServiceEffect(FetchHttpClient.Fetch, streamFetch),
                ),
        online: (guard, read) => onlineClient(guard)(api, read),
        site: makeSite({ http, origin }),
      });
    }),
  );
