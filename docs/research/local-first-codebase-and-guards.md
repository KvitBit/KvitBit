# Local-first client state: codebase audit and guard strategy

**Read 2026-12-08.** Base `8cc335bf` on `feat/local-first-indexeddb-state`. Read-only audit with `rg`, `sed` and direct reads. Nothing was installed or executed: the worktree has no `node_modules`, so Biome, `effect-tsgo`, `tsc`, `bun test`, knip and TLC were not run, and every grit and config sketch below is unrun. Repo claims cite the path and line read at this commit. External claims come from web search snippets; the pages were not opened (see Sources).

## Answer

1. **The web client has no local-first layer (high).** `apps/web/src` and `packages/ui-port/src` use no IndexedDB, Web Locks, BroadcastChannel, Cache API, WebSocket or EventSource (`rg`). Most server calls are TEA Commands over the typed client `KvitbitApi`. Nine raw request sites and the Better Auth path bypass it (Facts 2). Browser storage holds preferences, the last workspace, a report-export id, onboarding state and dismissed notices. The server reads two of these cookies during SSR (`apps/web/src/entry-server.ts:62,71`).
2. **Mobile's capture adapters are the only IndexedDB code and the only persistence the sweep found that compares a previous value before writing (high).** The web adapter writes only when the stored value still equals `previous` (`apps/mobile/src/platform/capture/capture-storage.web.ts:43-44`). The native adapter makes the same check in AsyncStorage under an in-process lock (`capture-storage.ts:12-23`). Template import and request mutation also persist domain state in AsyncStorage (`apps/mobile/src/features/documents/template-import.ts:185-228`), and their write discipline was not read in full.
3. **The server has write-side concurrency primitives and a partial read side (high).** Rows carry a revision used by `If-Match`. Writes accept `Idempotency-Key`. Lists page by cursor. The only collection-level tag is the CardDAV contacts `getctag`, a digest over active contacts (`apps/server/src/http/dav/store.ts:71-77`). The API has no `sync-collection` REPORT, change feed or tombstone, and no realtime push channel; polling is the only realtime mechanism. The repo already runs a read-sync pattern against external address books (`packages/adapters/src/carddav/client.ts:1-5`).
4. **Recommended guard: make the requirement type the boundary, backed by independent lint, boundary and test checks (medium; nothing run).** Pages and Commands should require a `LocalStore` service, never the transport. Only composition roots may import the transport. Enforce with a package subpath, a Biome `noRestrictedGlobals` and `noRestrictedImports` override, a GritQL rule for member-access aliases, a widened architecture test, and an import-reachability check. Each layer has a hole on its own (Inference).
5. **Three platform facts shape the design (medium; from search snippets).** IndexedDB transactions finish on their own once no request is pending, so network I/O cannot sit inside one (Facts 7). Safari has capped script-writable storage at seven days without user interaction since 2020; current behaviour is unconfirmed. Web Locks has broad support from Safari 15.4, so its unlocked fallbacks matter only on older devices.
6. **Decisions needed before implementation (high).** (a) Local-first supersedes the design doc's "Offline is a mobile capture queue only (decision Q9)" (`docs/design/ui-port-contracts.md:30`; Q9 at `:878`), so it needs a new ADR. (b) Placement: the design doc puts ports under `packages/ui-port` (package tree at `:38-47` lists `ports/`), and the source has no `ports/` directory. A new `packages/local-state` would contradict the design (see Placement). (c) Whether the CardDAV ctag and etag read path is the intended contacts sync surface, or a new delta endpoint is needed.

## Scope and method

- All five inspection areas were read. Mobile is included because it holds the IndexedDB, Web Locks and compare-before-write code and shares `packages/ui-port`.
- Raw-call sweeps covered `apps/web/src`, `packages/ui-port/src` and `apps/mobile/src`: `fetch`, `HttpClientRequest`, storage, IndexedDB, locks, BroadcastChannel, WebSocket, EventSource, caches, service workers and `navigator.storage`. Test files are excluded.
- `rg` skips hidden directories by default, so `.agents/` and `.claude/` were searched explicitly for this report.
- External research: six WebSearch queries in standard mode, covering IndexedDB transactions, Safari storage limits, Web Locks support, the local-first essay, SQLite on OPFS, and CRDTs. The pages were not opened, so each external claim summarises its snippet.
- `construct`: the `/construct` workflow is defined outside this repo. Inside it, `rg -i "\bconstruct"` finds ordinary English, code identifiers (`constructor`) and the domain phrase "Caller construction" (`docs/design/http-mcp-contracts.md:58`). No repo file names a `construct` command or skill.
- Format follows `docs/research/effect-cluster-workflow.md` and `docs/research/alchemy-gcp-nix.md`.

## Facts

### 1. Web client data flow (`apps/web`)

**Boot and layers**
- `apps/web/src/entry.ts:22` installs a demo `fetch` override when demo mode is on. `apps/web/src/demo/router.ts:133-152` replaces `globalThis.fetch` (assignment at `:152`).
- `entry.ts:26-46` builds the app. `services` is `Effect.context<Api.KvitbitApi>()` (`:27`), and the runner is `Effect.runPromiseWith(services)` (`:30`).
- `entry.ts:84-90` composes the layers: `StartupConfig.layer` over `WebServicesLive` (`:85`), then `RunApi.fromClient`, `Navigate.layer` and `browserAnalytics` (`:86-90`).
- `apps/web/src/app/api.ts:70-76` defines `WebServicesLive`: `Api.layer({ baseUrl, credentials: Api.sessionCookie, acceptLanguage })` over `FetchHttpClient.layer`.
- The server splices `#kb-state` into the HTML (`apps/server/src/http/site/ssr.ts:258`). The browser decodes it with `BootstrapJson` (`apps/web/src/app/root.ts:68-70`; reader at `apps/web/src/runtime/boot.ts:9-11`), then hydrates (`entry.ts:55-60`) or mounts fresh (`boot.ts:16-22`).
- `apps/web/src/app/initial-data.ts:10-14` defines the server-preloaded page data: `Share`, `AndroidRelease`, `Invitation`.

**Model and messages**
- `apps/web/src/app/root.ts:37-52` is the shell Model: `session`, `waitingForSession`, `route`, `prefs`, `lastWorkspace`, `initialData`, `toasts` (`:49`), `notifications` (`:51`).
- `root.ts:22-35` defines `NotificationsState`, which holds the unread-poll `etag` (`:26`).
- `root.ts:72-101` is the message union. It includes `ClickedSignOut` and `CompletedSignOut` (`:82-83`), `PolledUnread` (`:86`), and `GotInbox` and `FailedInbox` (`:96-97`).
- `apps/web/src/app/session.ts:24-33` defines `SessionState` (`Unknown | Anonymous | SignedIn | Unavailable`). `SessionUser` (`:15-22`) is built by `toUser` (`:53`).

**Pages and effects**
- `apps/web/src/app/page.ts:62-66` defines `PageReturn { model, commands?, outMessage? }`, and `:72-81` defines `PageDefinition`. A page's effects leave as Command values in `commands`.
- `page.ts:83-120` (`definePageImpl`) wraps `Html.component` (`:89`). It calls `assertActionOwner` (`:111`), runs `page.update` (`:112`) and sets `subscriptions` (`:116`).
- `apps/web/src/app/commands.ts:43` types `PageCommand<Message>` as `Command.Command<Message, RunApi>`.
- `commands.ts:21-41` defines `RunApi`, a `Command.Service`. `fromClient` (`:26-39`) reads `WebServices` (`:28`), picks `Api.KvitbitApi` and `HttpClient.HttpClient` (`:29`), and provides that context to each operation (`:33`). `static readonly layer` is at `:40`.
- `apps/web/src/app/api.ts:68` defines `export type WebServices = Api.KvitbitApi | HttpClient.HttpClient`. A page effect can therefore require the raw client.
- `commands.ts:45-54` (`apiCommandImpl`) takes `Effect<NoInfer<Message>, never, WebServices>` (`:48`). It decodes with `Schema.decodeUnknownOption(Schema.toType(message))` (`:50`), throws `Invalid <name> message` when decoding fails (`:52`), and wraps the result in `RunApi.make` (`:51`). `apiCommand` (`:56-68`) is its dual, and `defineApiCommand` (`:83-93`) is the typed wrapper.

**Errors**
- `api.ts:101-112` (`requestImpl`) runs one endpoint call. Its doc at `:98` reads "One API call as a never-failing Effect". The failure type is `Failure` (`api.ts:30-40`), built by `failureOf` (`:42-57`) from ui-port's `describeError` (`packages/ui-port/src/api/errors.ts:343`). `Failure` carries `tag`, `surface`, `text`, `issues`, `retryable`, `staleRevision`, `freshBotProof` and `requestId`.
- The public dual is `request` (`api.ts:114-124`).
- ui-port: `errors.ts:40-42` defines `Offline`. `:89` defines `UiError = WireError | AuthInvalid | Offline | Timeout | Cancelled | Unexpected`. `:120` defines `LOCAL_TAGS`. The `describeError` result type has `staleRevision` (`:246`) and `clearRequestKey` (`:248`).

**Remote data**
- `apps/web/src/app/remote.ts:15-22` defines `remoteSchema`. `:24-29` defines `Remote<A>` as `Idle | Loading | Loaded | Refreshing | Failed`. Every variant except `Idle` carries a `seq` (`seqOf`, `:35`). `remote.ts:1-7` is the design note.
- `load` (`:38`) starts a new request sequence. `isCurrent` (`:45`) gates `succeedImpl` (`:49`) and `failImpl` (`:58`), so replies from superseded requests are dropped.
- ui-port defines a second `Remote<A, E>` at `packages/ui-port/src/api/remote.ts:16`. Its variants are `Idle` (`:17`), `Loading` with `stale` (`:18`), `Ready` with `value` and `refreshing` (`:19`), and `Failed` with `error` and `stale` (`:20`). It has no `seq`. Mobile imports it (`apps/mobile/src/features/dashboard/dashboard-overview.tsx:2`).

**Session and auth**
- `session.ts:69-70` calls Better Auth `get-session` through `authFetch` (`api.ts:180`, implemented at `:170-192`). `authFetch` sends a raw `HttpClientRequest` built in `sendAuthRequest` (`api.ts:146`; request built at `:147`; sent through `fetchBrowser` at `:158`).
- `session.ts:86-87` then loads workspaces with `client.myWorkspaces.listMine()`.
- `packages/ui-port/src/api/client.ts:3-4` says Better Auth routes "go through the AuthClient port instead". No `AuthClient` is defined in ui-port (drift D7).

**Subscriptions and polling**
- `apps/web/src/app/notifications.ts:325` sets `POLL_INTERVAL = "60 seconds"`. `:328-338` merges a `Stream.tick` (`:333`) with window `focus` events (`:334`).
- `notifications.ts:85-102` (`fetchUnread`, exported at `:86`) reads the ETag itself. Its doc at `:85` says "The typed client drops non-revision ETags, so the conditional poll reads the header itself." It sends a raw `HttpClientRequest.get` (`:88`) with `if-none-match` (`:92`) through `fetchBrowser` (`:91`). `:105` wraps it in `apiCommand`.
- `apps/web/src/main.etsx:345` (workspace switcher shortcut), `:356` (date change) and `:388-392` (feedback, notifications, WebMCP) are the other subscriptions.

**Optimistic updates and write keys**
- ui-port's `optimisticList` (`packages/ui-port/src/api/optimistic.ts:112-115`) is not referenced by any file under `apps/web/src`. The only web optimistic code is page-local: `apps/web/src/page/settings/account.etsx:929` ("Applies `next` optimistically and saves `payload`; does nothing before the first load.").
- Four mobile files mention `optimistic`: `apps/mobile/src/features/price-list/use-price-list.ts`, `features/settings/document-defaults-section.tsx`, `features/settings/reminders-section.tsx` and `features/notifications/use-notification-preferences.ts`. These are word matches; how each uses the word was not read.
- ui-port's write-key helpers are `ensureRequestKey` (`packages/ui-port/src/api/request-key.ts:40-43`), `keyAfter` (`:45-61`), `idempotencyHeaders` (`:63-65`) and `ifMatchHeaders` (`:67-69`). `keyAfter` clears the key when the outcome is `Ok` or `describeError(error).clearRequestKey` is set (`:60`). Ten web files reference one of the four helpers (`rg -l`).

### 2. Client call-site inventory (production files; test doubles excluded)

| Capability | apps/web | packages/ui-port/src | apps/mobile |
|---|---|---|---|
| Raw global `fetch` | `app/browser.ts:35` (`globalThis.fetch` as the `FetchHttpClient.Fetch` service); demo override `demo/router.ts:134,152` | none | `session/auth-http.ts:96`; `platform/transfer/transfer.ts:105`; `platform/transfer/transfer.web.ts:98`; `runtime/analytics-platform.web.ts:15`; `platform/altcha/bot-proof.ts:96,101`; `platform/capture/blob-store.web.ts:27`; `features/settings/platform-helpers.ts:125` (`fetch(file.uri)`). `updates/app-version.ts:98,114` takes `globalThis.fetch` as a dependency. |
| Raw `HttpClientRequest` outside the typed client | 9 sites in 8 files: `page/public/android.etsx:142`; `page/settings/settings.ts:510,548`; `page/records/shared.etsx:1253`; `app/api.ts:147`; `runtime/feedback/feedback-overlay.ts:176`; `runtime/feedback/screenshot.ts:122`; `app/notifications.ts:88`; `app/browser.ts:109` | none | none. `runtime/api-client-runtime.ts:65` overrides the `FetchHttpClient.Fetch` service with `mobileApiFetch`. |
| Typed `KvitbitApi` | Named in six files: `app/api.ts`, `app/commands.ts`, `entry.ts`, `webmcp/context.ts`, `webmcp/register.ts`, `webmcp/tools.ts`. None under `page/`. `webmcp/tools.ts:166-167` and `:247` use it directly. `request(` appears on 56 lines under `page/` (in 10 files). | Defined at `api/client.ts:31-33`; `layer` `:244-246`; `layerFetch` `:249-250`; `HttpApiClient.make` `:233-234` | `runtime/api-client-runtime.ts:5-19` imports from `@kvitbit/ui-port/api`; `:42` chooses `bearer(token)` or the session cookie |
| `localStorage` | `app/prefs.ts:90,99`; `app/last-workspace.ts:42,59`; `app/report-export.ts:24,33,40` | none | none |
| Cookies | `kb_prefs` (`app/prefs.ts:50`; written through `writeCookie` at `:77-79` and `:94`; read at `:105`) and `kb_last_ws` (`app/last-workspace.ts:13`; written at `:63`; read at `:49`). The server reads both during SSR (`apps/web/src/entry-server.ts:62,71`). | none | none |
| `sessionStorage` (through `readSessionStorage` and `writeSessionStorage`, `app/browser.ts:54-73`) | `page/public/onboarding.etsx:36,218,229,238`; `app/notifications.ts:110,177` (dismissed notices) | none | none |
| AsyncStorage | none | none | `runtime/request-intent.ts:3,55-57` (intents; 24 h replay window at `runtime/request-intent-store.ts:19`); `workspace/last-workspace.ts:3,11-12`; `features/onboarding/onboarding-persistence.ts:8,112`; `features/reports/data-export.tsx:9,44-50` (pending export id); `features/notifications/push-enrollment-context.ts:4,184,256,303,364,388,422`; `features/documents/request-mutation.ts:10,68-79` (a scope appended to the intent key, then rotated); `features/documents/template-import.ts:12,109,185,226-228,257,273,286,312` (pending and completed import state, plus a snapshot) |
| SecureStore | none | none | `session/token-store.ts:2,10-12` (bearer token) |
| IndexedDB | none | none | `platform/capture/indexed-db.web.ts:9,12` (`indexedDB.open(name, 1)`, one object store); `platform/capture/capture-storage.web.ts:8-9` (store `jobs`, database `kvitbit-expense-capture`) |
| Web Locks | none | none | `runtime/request-intent.ts:40-51` (`withWebLock` returns `undefined` when Web Locks is missing, `:42`; the caller falls back to an in-process lock at `runtime/request-intent-store.ts:128`); `platform/capture/capture-storage.web.ts:52-54` (runs unlocked when `navigator.locks` is undefined) |
| BroadcastChannel, WebSocket, EventSource, `caches`, `navigator.storage` | none | none | none |
| Service worker and push | `app/notifications.ts:397-412` (`enrollWebPush`: `navigator.serviceWorker` at `:400`; `"PushManager" in globalThis` at `:402`; `register` at `:407`; `pushManager` at `:409`) | none | none |
| Analytics (third-party network) | `app/analytics.ts:133,150` | none | `runtime/analytics-platform.web.ts:15` |
| Module-level mutable state | `page/public/share.etsx:217` (`shareThemeCache`, cleared above 16 entries at `:232`); `runtime/feedback/screenshot.ts:81` (`assetDataUrlCache`); demo state as module-level `let` (`demo/settings.ts:139`, `demo/address-books.ts:9`) | `format/number.ts:98` (`Intl.NumberFormat` cache) | `runtime/request-intent-store.ts:62` (per-slot lock map, `:62-76`); `platform/capture/capture-storage.ts:10` (in-process lock map) |
| React hook use | 0 files contain `useState`, `useRef` or `useReducer` | Not applicable | 89 files |

What the sweep does not show:
- `packages/ui-port/src` has no raw `fetch`, storage, IndexedDB, locks, BroadcastChannel, WebSocket or EventSource references. It builds the typed client on Effect's `FetchHttpClient` (`api/client.ts:13`) and `HttpApiClient.make` (`:233-234`).
- The demo override (`demo/router.ts:133-152`) replaces `globalThis.fetch` for `/api/*` calls. A local-state layer needs a store fake in the same place.

### 3. Mobile and the shared contracts

- 181 mobile files and 55 web files name `@kvitbit/ui-port` (`rg -l`). Mobile imports `UiError`, `uuidV7` and `ApiResult` from `@kvitbit/ui-port/api` (`apps/mobile/src/runtime/request-intent.ts:2`) and `Remote` from `dashboard-overview.tsx:2`. Web imports the `Api` namespace (`apps/web/src/app/api.ts:8`) and keeps its own `Remote` (`apps/web/src/app/remote.ts`).
- Mobile is React 19 with no `@effect/ui` (`apps/mobile/package.json:60`). Hooks live in `features/**`, for example `features/expenses/use-expense-capture.ts:101` (`useCaptureQueueSummary`).
- **Auth differs by platform.** Web sends the session cookie (`apps/web/src/app/api.ts:70-76`, `credentials: Api.sessionCookie`). Mobile sends a bearer token from SecureStore and falls back to the session cookie when no token is stored (`apps/mobile/src/runtime/api-client-runtime.ts:42`; token store at `session/token-store.ts:10-12`).
- **The PWA shares an origin with the web app.** The mobile app is served under `/app/` with native navigation (`docs/adr/0006-effect-ui-web-adapter.md:25-26`). The push worker's scope is `/` so that it "never overlaps the mobile PWA worker under `/app/`" (`apps/web/src/app/notifications.ts:342`). IndexedDB is per origin, so both apps share one IndexedDB namespace (standard browser behaviour).
- **TypeScript libs.** `apps/mobile/tsconfig.json:4` adds DOM. `apps/web/tsconfig.json:4` adds `DOM` and `DOM.Iterable`. `packages/ui-port/tsconfig.json:2` extends `tsconfig.effect.json`, which extends `tsconfig.base.json` (`tsconfig.effect.json:2`). The base sets `lib: ["ES2023"]` (`tsconfig.base.json:5`), and no config in that chain adds DOM. So ui-port has no DOM lib.
- **Capture adapters.** The capture queue's port is `CaptureStorage`, with `load`, `save(scope, value, previous)` and `lock` (`apps/mobile/src/platform/capture/capture-storage-port.ts:1-5`).
  - Web `save` (`capture-storage.web.ts:38-48`) reads the stored value in a `readwrite` transaction (`:41`) and writes only when it equals `previous` (`:43`); otherwise it aborts (`:44`). `lock` (`:49-56`) uses `navigator.locks.request` keyed `kvitbit-expense-capture:${scope}` (`:52-54`).
  - Native `save` (`capture-storage.ts:12-23`) reads through a dynamic AsyncStorage import (`:6`), compares (`:20`) and then writes (`:22`). Its safety depends on the in-process lock (`lock` at `:33-45`; map at `:10`).
  - An abort surfaces through `transaction.onabort` (`indexed-db.web.ts:52-59`) as `PlatformOperationFailed`, with the fallback text "Receipt queue changed while saving" (`:56`). The native path uses the same text (`capture-storage.ts:21`).
- **Request intents** persist to AsyncStorage (`request-intent.ts:55-57`) with a 24 h replay window (`request-intent-store.ts:19`). They are serialised by a per-slot lock: `withWebLock` (`request-intent.ts:40-51`) when Web Locks exists, otherwise the in-process semaphore map (`request-intent-store.ts:62-76`, selected at `:128`).

### 4. Server and API contract readiness

| Primitive | Present | Where | Gap for local-first |
|---|---|---|---|
| Per-row revision | `revision` integer, NOT NULL, default 1 (rule S2) | `packages/db/src/schema/columns.ts:8,22` | none |
| Strong ETag | Strong tags only; weak tags and `*` are rejected (doc at `packages/api-contract/src/http.ts:12`) | `packages/api-contract/src/http.ts:12-19` | none |
| ETag on success | Only for endpoints annotated `Revisioned` (`http.ts:52-55`; set at `apps/server/src/http/edge/response.ts:117`) | as left | Collection responses carry no ETag (inference from `http.ts:52-55`). |
| `If-Match` on writes | Missing gives 428; core's `Conflict{revision_changed}` gives 412 with the current revision; every other conflict stays 409 (`apps/server/src/http/conventions.ts:38-39`, mapping at `:45-54`; response at `apps/server/src/http/edge/response.ts:55`) | `http.ts:27`; `conventions.ts:37-57` | The client rebase policy is not specified. |
| `Idempotency-Key` | 8 to 128 characters of `[A-Za-z0-9_-]` (`http.ts:21-25`); mapped to a request key (`apps/server/src/http/conventions.ts:59-65`) | core request log at `packages/core/src/store/CoreStore.ts:135` | Server key retention not verified. |
| Replay signal | Server sets `Idempotent-Replayed: true` (`apps/server/src/http/edge/response.ts:112`); client reads it (`packages/ui-port/src/api/client.ts:69,107`) | core flag read at `conventions.ts:32-35` | none |
| Cursor paging | `cursor` (max length 512) and `limit` 1 to 100, default 50 (`http.ts:37-50`); keyset SQL at `apps/server/src/persistence/repos/reportArchivePages.ts:72-76`; base64 cursor bound to its document at `packages/core/src/modules/sharelinks/members.ts:137-142,157` | as left | Cursors are opaque and query-bound. There is no change cursor. |
| Conditional GET, HttpApi | `If-None-Match` on the unread-count poll only (`packages/api-contract/src/groups/notifications.ts:47-48,226`) | as left | One endpoint. |
| Conditional GET, other routes | CardDAV GET (`apps/server/src/http/dav/routes.ts:274`); server card (`apps/server/src/http/site/routes.ts:247`) | as left | Not part of the HttpApi. |
| CardDAV collection tag | `cs:getctag` is an MD5 digest over `id:revision` of active contacts (`apps/server/src/http/dav/store.ts:71-77`; emitted at `routes.ts:95-99`) | as left | A whole-collection indicator only. Clients must list and compare etags. |
| CardDAV per-card etag | `"<revision>"`, numeric (`store.ts:34,39`; `routes.ts:85,174,234`) | as left | none |
| CardDAV vCard `REV` | ISO timestamp from `updated_at` (`store.ts:55,94`); serialised as `REV:` (`packages/adapters/src/vcard/serialize.ts:70`) and parsed (`packages/adapters/src/vcard/parse.ts:93`) | as left | Not used for etags. A change hint at most (inference). |
| CardDAV reports | Only `addressbook-multiget` is advertised (`routes.ts:64-65`; MULTIGET matcher at `apps/server/src/http/dav/xml.ts:31`). No `sync-collection` in `apps/`, `packages/` or `infra/` (`rg`). | as left | No sync token, so no delta. |
| CardDAV outbound client | Read-only client for external books: PROPFIND depth 1 for etags, then multiget of changed hrefs; conditional GET for `.vcf` (`packages/adapters/src/carddav/client.ts:1-5`) | as left | The repo's own read-sync pattern; a precedent for a contacts cache. |
| Timestamps in responses | ISO strings in views: `createdAt` (`packages/api-contract/src/groups/notifications.ts:39`), `lastProbeAt` (`packages/api-contract/src/groups/addressBooks.ts:45`), `expiresAt` and `lastUsedAt` (`packages/api-contract/src/edge.ts:88-90`). `updatedAt` appears in no contract file. | as left | No request parameter filters by time: no `since`, `updatedAfter` or `modified*` in `packages/api-contract/src`. |
| Deletions | No tombstone, `deletedAt` or `archivedAt` in `packages/api-contract/src`. CardDAV omits archived contacts from listings (`dav/store.ts:75,82,96`). | as left | A cache learns of removals only by refetch. |
| Change feed or delta | None. The `unstableSince` field (`packages/api-contract/src/groups/addressBooks.ts:44`) is a health value, not a cursor. | as left | Missing. |
| Realtime channel to clients | None in app code. Web Push subscription code exists (`apps/web/src/app/notifications.ts:397-412`) but is not used for data sync in the files read. No `text/event-stream` in `apps/`, `packages/` or `infra/` outside tests. `EventSource` is only a type name (`packages/core/src/modules/addressBooks/health.ts:38`). Clients poll every 60 s (`apps/web/src/app/notifications.ts:325`). The MCP endpoint is a stateless Streamable HTTP JSON-RPC dispatcher (`apps/server/src/mcp/transport.ts:2`). One integration test sends an `Accept` header that lists `text/event-stream` (`apps/server/test/integration/static-mounts.integration.ts:262`). | as left | Whether the MCP transport library ever streams is not verified. |
| Outbound webhooks | Signed; `WebhookView` (`packages/api-contract/src/groups/notifications.ts:125-138`; ADR-0011) | as left | Server to customer only. |
| Money and numbers | Server-authoritative, with pessimistic writes (`docs/design/ui-port-contracts.md:27-28`, decisions 4 and 5). Gapless numbering through Postgres transactions (`docs/adr/0004-hexagonal-core-ports.md:3`). | as left | A local engine must not write these offline. |

### 5. Enforcement machinery

**Biome and GritQL**
- `biome.jsonc:2` pins the schema to 2.6.9. The plugin array runs from `:28` to `:375`, and the rules live in `lint/` (39 `.grit` files).
- Plugin scoping uses `includes` globs with `!` exclusions. Examples: `no-bare-promises` (`path` at `:116`, block `:115-125`); `no-direct-effect-runs` (`path` at `:127`; exceptions at `:144-149`, including `apps/web/src/entry.ts` at `:147` and `entry-server.ts` at `:148`); `no-direct-process-env` (`path` at `:153`); `no-throw-in-effect-modules` (`path` at `:168`); `no-try-catch` (`path` at `:182`).
- The layer-boundary precedent is the `apps/**` override at `biome.jsonc:476-507`. Its `paths` entry blocks `@kvitbit/core/runtime` (`:485-487`, message at `:486`). Its `patterns` group blocks internal core modules (`:488-502`) with the message "Surface adapters use the core user port." (`:503`).
- ADR-0012 states the rule: "Surface adapters use the user port. An import rule reserves the runtime package entry point for server runtime and worker wiring." (`docs/adr/0012-user-and-runtime-operation-ports.md:13`). It also requires CI to check "declared routes, credential requirements, and coverage against the user port" (`:17`).
- `lint/no-direct-process-env.grit` (19 lines) is the model for file-level GritQL: `file($name, $body)`, `$body <: contains bubble`, and `register_diagnostic`.
- `lint/no-direct-effect-runs.grit:93` defines `effect_receiver()`, which tracks `Effect` aliases. Its file-level rule is at `:230-267` (`register_diagnostic` at `:265`).
- `lint/design-system-one-way-imports.grit` states the layer rule in its header (`:4-8`). Its mobile-features rule is at `:35-46`; its web rule, which stops apps importing each other, is at `:47-58`.
- `lint/no-leaked-send.grit:4-29`, `lint/no-create-send.grit:4-16` and `lint/no-non-jsx-effect-ui.grit:60-70` restrict Effect UI `send` values and element construction. `docs/adr/0008-etsx-jsx-for-effect-ui-web.md:31` says Biome applies the JSX rule "throughout `apps/web/src`".
- `apps/web/package.json:11` lint runs `biome check`, then `scripts/biome-etsx.mjs`, then `scripts/check-import-cycles.mjs`.

**TypeScript and Effect**
- `tsconfig.base.json` sets `strict`, `exactOptionalPropertyTypes` (`:11`), `noUncheckedIndexedAccess` (`:12`), `verbatimModuleSyntax` (`:20`), `erasableSyntaxOnly` (`:26`) and `lib: ["ES2023"]` (`:5`).
- `tsconfig.effect.json:4-8` loads `@effect/language-service`. Its diagnostics include `missingEffectContext` (`:20`), `missingLayerContext` (`:22`), `leakingRequirements` (`:49`), `globalFetch` (`:68`), `globalFetchInEffect` (`:69`), `globalJson` (`:71`), `processEnv` (`:83`), `missingEffectServiceDependency` (`:128`) and `preferBarrelImport` (`:135`).
- `apps/web/package.json:12` runs `effect-tsgo tsc@7.1.0-beta`. `:43` pins `typescript` 6.0.2. The mismatch between the two was not analysed.

**Architecture tests**
- `apps/web/test/verify/tea-invariants.test.ts`:
  - `:965-968` walks files with `Bun.Glob`.
  - `:991-996` forbids `react`, `react-dom` and `foldkit` (and `@foldkit/*`).
  - `:1012` sets `browserGlobals` to `document`, `window`, `localStorage` and `sessionStorage`.
  - `:1013` sets `effectFactories` to `sync`, `promise`, `tryPromise`, `gen` and `suspend`.
  - `:1017` is `sourceViolations`. Its import check is at `:1055`. Its browser-access check (`:1060-1076`) runs only when `page && !deferred`.
  - `:1078-1092` marks a callback as deferred when it is passed to one of those factories, including a `try:` callback whose parent call is one of them. `Effect.try` is not in the list, so its callbacks are flagged.
  - `:1118-1147` scans `src` and `test`. The browser-access check is limited to `src/page/` (`:1129`). `:1146` checks dependency names in `package.json`.
- `apps/web/test/verify/send-leaks.test.ts` is a separate 275-line test.

**Knip, CI and scripts**
- `knip.ts:6` sets `includeEntryExports: false`. `knip.ts:7-14` registers the `.etsx` compiler. `knip.ts:15-69` declares workspaces.
- `package.json:12` `lint` runs turbo lint, then `check:cycles` and `check:ts-directives`. `:13` is `lint:root`. `:60` is `test:lint-rules` (`bun test ./lint`). `:63` is `check:changed`. `:64-66` are the knip scripts, with `knip:check:exports` at `:65`. `:72` is `check:ts-directives`. `:73` is `check:cycles`, which runs `scripts/check-import-cycles.mjs` over `apps packages infra formal scripts lint`.
- `scripts/check-import-cycles.mjs:5` imports `@babel/parser`, so it already parses ASTs.

**Formal and skills**
- `formal/manifest.json:1-16` holds `schemaVersion`, `syncCommit`, `toolchain` and a `checks` array (from `:8`). The first entry, `selftest.counter`, has `skill`, `tier`, `kind`, `spec`, `config` and `mutants` fields.
- No manifest entry covers `apps/web`, `packages/ui-port` or `apps/mobile` (`rg`). The `formal/` subdirectories are `idempotency`, `lifecycle`, `numbering`, `outbox`, `release`, `selftest` and `toolchain`.
- `AGENTS.md:9-19` is the path-to-skill table. No row names `apps/web`, `packages/ui-port`, `apps/mobile` or `verify-web-tea`.
- `.agents/skills/verify-web-tea/SKILL.md:2` names the skill. `:24` is its Coverage section, `:37` the TypeScript syntax scan, `:41` the send-leak check, and `:56` Run. A non-hidden `rg` finds no `verify-web-tea` reference outside this note.
- `docs/adr/0005-formal-verification.md:76` (Tier 1): a PR that changes covered code fails the `formal` job until it carries a separate maintenance commit. `:77` (Tiers 2 and 3): "drift is annotated only; a stale covered digest blocks a release, not a merge."

### 6. Documented intent versus implementation (drift)

- **D1, offline scope.** `docs/design/ui-port-contracts.md:30` says "Offline is a mobile capture queue only (decision Q9)" and "Every other write needs connectivity." Q9 is recorded at `:878`. Local-first supersedes this, which needs an ADR, not a design-doc edit.
- **D2, framework naming.** ADR-0006, "Use Effect UI for the web adapter", is accepted 2026-11-26 and supersedes ADR-0001 (`docs/adr/0006-effect-ui-web-adapter.md:1-3`). `ui-port-contracts.md:1` and `:5` still say Foldkit. Treat ADR-0006 as current.
- **D3, import rule not enforced as written.** `ui-port-contracts.md:59` says "Allowed imports, enforced by `dependency-cruiser` (or ESLint `no-restricted-imports`) in CI:". No `dependency-cruiser` configuration exists in the repo. The Biome override at `biome.jsonc:476-507` implements part of the rule, for the core runtime and user port only.
- **D4, package layout.** The tree at `ui-port-contracts.md:38-47` lists `tea/`, `api/`, `ports/`, `routes/`, `theme/`, `format/`, `shell/`, `screens/` and `testing/`. The source has `api/`, `format/`, `i18n/`, `style/`, `theme/` and `view-models/`, plus the files `download.ts`, `index.ts`, `json.ts`, `oauth-icons.ts` and `text.ts`. Section 2.3 names `@kvitbit/ui-port/api/KvitbitApi.ts` (`ui-port-contracts.md:164`); the code is at `api/client.ts:31-33`.
- **D5, capture store.** Section 5.4 (`ui-port-contracts.md:856`) specifies `CaptureStore` (`:868`), with SQLite on Android. No `CaptureStore` exists in code. The shipped port is `CaptureStorage` on AsyncStorage (`capture-storage.ts:6`), and `expo-sqlite` is absent from `apps/mobile/package.json`.
- **D6, KeyValue port.** Section 5.4 specifies `KeyValue` "for caches only" (`ui-port-contracts.md:867`). No `KeyValue` port exists in code. Two comments refer to it (`apps/web/src/app/last-workspace.ts:3`; `apps/mobile/src/workspace/last-workspace.ts:1`), and both use storage directly.
- **D7, AuthClient port.** Section 5.1 (`ui-port-contracts.md:752`) specifies `AuthClient`. ui-port does not define it, but its comments refer to it (`packages/ui-port/src/api/client.ts:4`; `packages/ui-port/src/api/errors.ts:81,123,260`). Mobile has `apps/mobile/src/features/auth/auth-port.ts`. Web calls `/api/auth` through `authFetch` (`api.ts:170-192`).
- **D8, adapter prohibitions.** Section 7.3 is titled "What each adapter must not do" (`ui-port-contracts.md:1029`), and `:1031` says to "Call `KvitbitApi` or `AuthClient` outside a ui-port Command." Nothing enforces this, and the raw-request sites in section 2 break it.
- **D9, two `Remote` types.** Web at `apps/web/src/app/remote.ts:24-29`; ui-port at `packages/ui-port/src/api/remote.ts:16`. Mobile imports the ui-port one.
- **D10, routing.** `verify-web-tea` is not routed in `AGENTS.md`, and no formal check covers client code.
- **D11, scanner scope.** The architecture test is narrower than the skill's description:
  - it checks browser globals only under `src/page/` (`:1129`), and only four names (`:1012`);
  - it exempts browser access inside callbacks passed to `Effect.sync`, `promise`, `tryPromise`, `gen` and `suspend` (`:1013`, `:1078-1092`). It does not exempt `Effect.try`, so a `try:` callback there is flagged. A `localStorage` read inside `Effect.sync` in a page passes;
  - it does not check `fetch`, `indexedDB`, `caches`, `navigator.locks`, `XMLHttpRequest`, `HttpClientRequest` construction or `Effect.serviceOption`.

### 7. External platform constraints (search snippets; pages not opened)

- **IndexedDB transactions finish on their own.** MDN's IDBTransaction reference says the browser finalises a transaction once the script has stopped queuing work and everything already queued has finished, while the transaction is still active (https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction). MDN's `commit()` page says an explicit commit is usually unnecessary (https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction/commit). The exact timing is loosely specified. W3C TAG review #316 concerns an explicit commit API (https://tag-github-bot.w3.org/gh/w3ctag/design-reviews/316). Search results also mention a 2025 spec proposal to limit auto-commit to inactive transactions, which was not read.
  - Consequence: no network `await` inside a transaction. Read, call the network outside any transaction, then write in a new transaction.
- **Safari caps script-writable storage.** The search summary of web.dev says the cap arrived with Safari 13.1 and iOS 13.4 (2020) and erases script-writable storage (IndexedDB, LocalStorage, SessionStorage, media keys, service worker registrations, and the Cache API) after seven days without user interaction (https://web.dev/articles/storage-for-the-web). The same summary says installed home-screen PWAs fall outside the policy, and that default storage stays evictable until the site requests persistence. The sources found do not settle whether `navigator.storage.persist()` exempts a browser tab from the cap, and the dated material is mostly 2020 to 2023.
  - Consequence: a browser-tab cache can disappear after a week away. Unsent writes cannot be rebuilt from the server, so flush the outbox first. The mobile PWA may be exempt when installed; this was not checked against Kvitbit's manifest.
- **Web Locks is broadly supported.** MDN's Web Locks API page (https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API) describes it as available in secure contexts and workers. Search summaries of caniuse (https://caniuse.com/mdn-api_navigator_locks) and web-features (https://web-platform-dx.github.io/web-features-explorer/features/web-locks) give Chrome 69, Edge 79 and Firefox 96 on desktop, and Safari 15.4 as the first Safari with support. The W3C document is still a Working Draft (https://www.w3.org/TR/web-locks/).
  - Consequence: the unlocked fallbacks in the mobile code matter only on Safari 15.3 and older (Facts 2).
- **Local-first principles.** Kleppmann, Wiggins, van Hardenberg and McGranaghan's essay "Local-first software: you own your data, in spite of the cloud" (2019) sets out seven ideals (https://inkandswitch.com/local-first/; accepted version at https://www.repository.cam.ac.uk/handle/1810/297581). The essay itself was not opened, so its ideals are not restated here.
- **SQLite on OPFS.** SQLite's Wasm documentation recommends the OPFS SAHPool VFS where COOP and COEP headers cannot be served, because the other OPFS variants need SharedArrayBuffer. The same page notes that incognito and guest modes may have smaller quotas or no persistence (https://sqlite.org/wasm/doc/trunk/persistence.md).
  - Consequence: SQLite on OPFS is an option for relational local queries without the header requirement. It was not spiked. Mobile has no SQLite (`expo-sqlite` absent).
- **CRDTs.** Shapiro, Preguiça, Baquero and Zawirski, "Conflict-free Replicated Data Types", INRIA RR-7687 (2011; HAL inria-00609399, https://hal.archives-ouvertes.fr/inria-00609399v1). A conference version appeared at SSS 2011, pp. 386-400, per a bibliographic listing in search results (https://www.cs.tufts.edu/~nr/cs257/archive/marc-shapiro/CRDTs_SSS-2011.pdf). The search summary says the paper gives conditions under which replicas converge without a coordination step.
  - Consequence: CRDTs fit collaborative text. Money and numbering stay server-authoritative (`docs/design/ui-port-contracts.md:27-28`; ADR-0004 `:3`).

## Inference

### Why one layer is not enough

- **Types alone have holes.** `Effect.serviceOption` does not add its service to the requirement type. `packages/domain/src/ports.ts:294-297` says so for `RequestOutcome`: core reads it with `Effect.serviceOption`, "so it never appears in a method's `R` channel". Web uses the same call for optional services (`apps/web/src/app/commands.ts:31`; `apps/web/src/app/api.ts:93`), and ui-port uses it for `RequestInit` (`packages/ui-port/src/api/client.ts:214`). Whether the same holds for `KvitbitApi` is to be checked in effect@4.2.0. Separately, `RunApi.fromClient` hands the raw client to every operation (`commands.ts:29,33`), so the requirement type alone does not stop a Command from reaching the transport.
- **Lint alone misses re-exports and relative specifiers.** `noRestrictedImports` matches import text. A barrel can re-export the client, and relative imports such as `../app/browser` may not match package-name globs.
- **Architecture tests alone see too little.** Today's scanner covers `src/page/` and four globals (D11).

### Layer 1: package and module boundary

- **1a. Move the transport out of the contracts namespace.** `packages/ui-port/src/api/index.ts:1` re-exports `./client`, and `packages/ui-port/src/index.ts:1` exposes the whole `api` directory as `Api`. Move `client.ts` behind a subpath, `./api/transport`, keep `./api` for contracts, and add the entry to the `exports` map (`packages/ui-port/package.json:6-12`, which already has `"./api"` at `:12`). Allowlisted importers, the only places that may import the transport: `apps/web/src/app/api.ts:8,71-74`; `apps/web/src/app/commands.ts:29`; `apps/web/src/entry.ts:27`; `apps/web/src/entry-server.ts:88`; `apps/mobile/src/runtime/api-client-runtime.ts`. The WebMCP files (`apps/web/src/webmcp/{register,context,tools}.ts`) should move onto the store (Layer 3).
- **1b. Port in ui-port.** Add `packages/ui-port/src/local/` with a `LocalStore` `Context.Service`, in the style of `KvitbitApi` (`client.ts:31-33`), exported as `./local`. Keep the outbox types and the reconcile decision there, with no DOM and no transport imports.
- **1c. Composition roots.** Build the transport layer and the IndexedDB adapter only in a new `apps/web/src/local/`. Provide them from `entry.ts:84-90` and from `entry-server.ts`, which also uses `RunApi.layer` (`:88`).
- **1d. Optional provenance seal.** `packages/core/src/internal/system.ts` seals a value in a module-private `WeakSet`, and `packages/core/src/index.ts:27` says `internal/` is never exported. The same seal could guard a `SyncEngine` capability that only the composition root creates. It is needed only if provenance must be checked at runtime. Exports and types are enough for a first step.

### Layer 2: Biome and GritQL

**2a. `noRestrictedGlobals` for browser and network globals.** The docs snippet says the rule takes `deniedGlobals` (name to message), is not recommended, and defaults to warning. Set `level` explicitly. The rule group and full schema are unverified.

```jsonc
// biome.jsonc, sketch (not run). Add an override next to the apps/** override at :476.
{
  "includes": [
    "apps/web/src/**",
    "!apps/web/src/app/api.ts",
    "!apps/web/src/app/browser.ts",
    "!apps/web/src/demo/**",
    "!apps/web/src/entry.ts",
    "!apps/web/src/entry-server.ts",
    "!apps/web/src/local/**"
  ],
  "linter": {
    "rules": {
      "style": {
        "noRestrictedGlobals": {
          "level": "error",
          "options": {
            "deniedGlobals": {
              "fetch": "Network calls go through LocalStore (ui-port-contracts 2.3).",
              "XMLHttpRequest": "Network calls go through LocalStore.",
              "indexedDB": "IndexedDB belongs to the local-store adapter.",
              "caches": "Cache API belongs to the local-store adapter.",
              "localStorage": "Preferences go through a KeyValue port (ui-port-contracts 5.4).",
              "sessionStorage": "Session keys go through a KeyValue port."
            }
          }
        }
      }
    }
  }
}
```

Caveats: the browser-storage files in the migration inventory must be excluded or migrated before this is enabled: `app/prefs.ts`, `app/last-workspace.ts`, `app/report-export.ts` and `app/notifications.ts`. The rule may not flag `globalThis.fetch` or `navigator.locks` member access; Layer 2c covers those.

**2b. `noRestrictedImports` for UI-facing paths.** The docs snippet says `paths` entries take `importNames` or `allowImportNames` (not both), and `patterns` take `group` with `importNamePattern` or `invertImportNamePattern`, from 2.2.0. The repo already uses `paths` and `patterns` with `group` (`biome.jsonc:485-502`).

```jsonc
// biome.jsonc, sketch (not run)
{
  "includes": [
    "apps/web/src/{page,ui}/**",
    "apps/mobile/src/{features,ui}/**"
  ],
  "linter": {
    "rules": {
      "style": {
        "noRestrictedImports": {
          "level": "error",
          "options": {
            "paths": {
              "@kvitbit/ui-port/api/transport": "Pages reach the server only through LocalStore (ui-port-contracts 7.3). Proposed subpath."
            },
            "patterns": [
              {
                "group": ["effect/http/*", "effect/http-api/*"],
                "message": "Raw HTTP belongs to the local-store transport (ui-port-contracts 2.3)."
              },
              {
                "group": ["**/app/browser"],
                "importNamePattern": "^(fetchBrowser|fetchBrowserOk|downloadFile|readSessionStorage|writeSessionStorage)$",
                "message": "Browser transport and storage helpers are shell-only."
              }
            ]
          }
        }
      }
    }
  }
}
```

Caveats: three page files import `effect/http/*` today (`page/public/android.etsx`, `page/settings/settings.ts`, `page/records/shared.etsx`), so they need migration or explicit exclusions. `runtime/feedback/*` imports it too but sits outside these includes. Whether `**/app/browser` matches relative specifiers such as `../../app/browser` is unverified.

**2c. GritQL `lint/no-raw-transport.grit` (sketch, not run).** This catches member access on globals and aliasing, which the text rule misses. It follows the `file($name, $body)` and `contains bubble` shape of `lint/no-direct-process-env.grit`. The member variable is `$member`, distinct from the file-name binding `$name`.

```grit
engine biome(1.0)
language js(typescript, jsx)

file($name, $body) where {
  $body <: contains bubble {
    or {
      JsIdentifierExpression() as $use where {
        $use <: r"^(?:fetch|XMLHttpRequest|indexedDB|caches|localStorage|sessionStorage|BroadcastChannel|WebSocket|EventSource)$"
      },
      JsStaticMemberExpression(object=$receiver, member=$member) as $use where {
        $receiver <: or { `globalThis`, `window`, `self`, `navigator` },
        $member <: r"^(?:fetch|XMLHttpRequest|indexedDB|caches|localStorage|sessionStorage|locks|BroadcastChannel|WebSocket|EventSource)$"
      }
    } where {
      register_diagnostic(span=$use, message="[no-raw-transport] Network and browser storage belong to the local-store adapter (ui-port-contracts 7.3).", severity="error")
    }
  }
}
```

Exemptions go in the plugin `includes`, as `biome.jsonc:126-151` does. Add cases to `lint/lint-rules.test.ts`, whose harness invokes rules at `:742-754`. The field names `object` and `member` follow `no-direct-process-env.grit`, but the rule has not been run. The `JsIdentifierExpression` branch will also match local variables with those names, so it needs a scope check before it is enabled.

**2d. GritQL `lint/no-transport-lookup.grit` (sketch).** Flag `serviceOption`, `service`, `context` and `provideService*` calls whose argument names `KvitbitApi` or `HttpClient`. Reuse the `effect_receiver()` pattern from `lint/no-direct-effect-runs.grit:93` to track `Effect` aliases.

**2e. Module-level mutable state (warn first).** Flag top-level `let` and `new Map` or `new Set` under `apps/web/src/{app,page,ui,runtime}`, excluding `demo/**`. This would hit `share.etsx:217` and `screenshot.ts:81`. Both are caches, and `share.etsx:232` already bounds its cache, so start at warn.

**2f. Hooks.** Web has no hook files, and React is forbidden in web tests (`tea-invariants.test.ts:991-996`). Keep it that way. Mobile has 89 files that use hooks, so any local-state hook needs its own rule: a `use-local-*` hook as the only route to domain entities. This is a design choice, not a settled rule.

### Layer 3: TypeScript and Effect `R`

Split the requirement type so pages cannot name the transport.

```ts
// apps/web/src/app/api.ts (proposed; WebServices is at :68 today)
export type ShellServices = Api.KvitbitApi | HttpClient.HttpClient; // request, authFetch, fetchSession
// apps/web/src/app/commands.ts (proposed)
export type PageServices = LocalStore; // apiCommandImpl requirement at :48, :59, :66, :90
```

- `RunApi.fromClient` (`commands.ts:26-39`) would provide only `LocalStore` to operations. The `Context.pick` at `:29` would pick `LocalStore`.
- `request` (`api.ts:101-124`) and `authFetch` (`api.ts:170-192`) would require `ShellServices`. A page effect that needs the raw client would then have a requirement outside `PageServices`, and fail to compile. This relies on Effect's covariant `R`; verify with `effect-tsgo`.
- The migration cost is the real constraint: 56 lines under `apps/web/src/page` contain `request(`, plus the nine raw-request sites and the WebMCP tools.
- Keep the existing diagnostics `missingEffectContext`, `missingLayerContext`, `leakingRequirements` and `missingEffectServiceDependency` (`tsconfig.effect.json:20,22,49,128`).
- ui-port has no DOM lib, so IndexedDB types cannot appear in the port or the engine. The IndexedDB adapter belongs in `apps/web` (DOM at `apps/web/tsconfig.json:4`) or a DOM-lib package. `fetch` typing in ui-port may come from ambient Bun types, so the missing DOM lib alone does not stop `fetch` in ui-port. Layer 2c covers it. Verify with a typecheck spike.

### Layer 4: tests, CI and formal

- **4a. Extend `tea-invariants.test.ts`.** Widen the browser-access scope at `:1129` from `src/page/` to `src/` minus an explicit transport allowlist. Extend `browserGlobals` (`:1012`) with `fetch`, `XMLHttpRequest`, `indexedDB`, `caches`, `BroadcastChannel`, `WebSocket`, `EventSource` and `navigator.locks`. Keep the deferred exemption (`:1078-1092`) for DOM reads only, not for transport calls. Add a check for `HttpClientRequest.get|post|put|patch|delete|make` outside the allowlist.
- **4b. Reachability test.** Extend `scripts/check-import-cycles.mjs`, which already parses with `@babel/parser` (`:5`) and runs from `package.json:73`. Walk the transitive import graph from `apps/web/src/{page,ui,webmcp}/**` and `apps/mobile/src/features/**`. Fail if any path reaches the transport subpath. This catches barrel re-exports, which text rules miss.
- **4c. Knip.** Once transport leaves the contracts namespace, `knip --exports` (`package.json:65`) will report transport exports used only inside the composition roots. Keep `knip.ts:6`.
- **4d. Skills and routing.** Update `verify-web-tea` (`SKILL.md:24-41`) to describe the widened scan. Add `AGENTS.md` rows (table at `:9-19`) for `apps/web/src/**` and `packages/ui-port/src/local/**`. Consider a `verify-local-state` skill.
- **4e. Formal model, targeted.** Add `formal/local-outbox/` with a TLC model of the client outbox. Cover:
  - per-entity ordering;
  - revision compare-and-set, with 412 leading to a rebase or a user-visible conflict;
  - reuse of the `Idempotency-Key` across retries, following `keyAfter` (`request-key.ts:45-61`);
  - Web Locks exclusion across tabs;
  - wipe on sign-out.
  Register it in the `checks` array (`formal/manifest.json:8-16`), add an `AGENTS.md` row, and follow ADR-0005's maintenance-commit rule (`docs/adr/0005-formal-verification.md:76`). Money and numbering stay server-authoritative (`ui-port-contracts.md:27-28`; ADR-0004 `:3`), so the model should cover only the reconcile rules for the write paths that may run offline.
- **4f. Coverage precedent.** ADR-0012 already has CI check "declared routes, credential requirements, and coverage against the user port" (`docs/adr/0012-user-and-runtime-operation-ports.md:17`). A local-state operation catalogue would follow the same pattern: every feature declares its store operations, and CI checks the declaration.

### Placement

- **Option A, recommended.** Put the port and pure engine in `packages/ui-port/src/local/`, and the transport and IndexedDB adapters in `apps/web/src/local/`. Later, move the IndexedDB helper into a DOM-lib package that mobile can share (DOM at `apps/mobile/tsconfig.json:4`). This matches the design doc's rule, "Platform reach goes through ports." (`ui-port-contracts.md:29`), with storage among the ports on that line.
- **Option B.** A new `packages/local-state` with its own `exports`. Encapsulation is cleaner, but it moves the ports out of ui-port, which sections 0.6 and 5.4 contradict. It needs a design-doc update.
- **Web first,** but shape the port so mobile's `CaptureStorage` (`capture-storage-port.ts`) can migrate onto it later.

### Local-first constraints that follow from the repo and the platform

- **Shared origin, per-user data.** IndexedDB is per origin, and the PWA shares `/`. Scope database names to the user (`apps/web/src/app/session.ts:15-22`) and workspace. Do not reuse `kvitbit-expense-capture` (`capture-storage.web.ts:9`). Sign-out already has `ClickedSignOut` and `CompletedSignOut` messages (`root.ts:82-83`), the natural place to wipe local state.
- **Revisions are per row.** The HttpApi offers no collection tag (inference from `http.ts:52-55`). Only the CardDAV `getctag` covers a collection, and it is a whole-set digest. A list cache can detect staleness only by refetching.
- **No tombstones.** Removals are invisible to a cache until refetch. CardDAV drops archived contacts from listings without a tombstone (`dav/store.ts:75,82,96`).
- **Replay windows differ.** Mobile intents expire after 24 h (`request-intent-store.ts:19`). Server key retention is unverified.
- **Eviction.** No `navigator.storage.persist()` call exists in `apps/web`, `packages/ui-port` or `apps/mobile` (`rg`). Safari's seven-day cap (Facts 7) can clear a browser tab's storage. Treat the local store as a rebuildable cache, and flush unsent writes first, because an unsent outbox row cannot be rebuilt from the server.
- **Encryption.** No client code encrypts cached data: `rg -i encrypt` finds no match in `apps/web/src`, `apps/mobile/src`, `packages/ui-port/src`, `packages/api-contract/src` or `docs/design/ui-port-contracts.md`. The server encrypts push-device tokens with AES-256-GCM (`docs/design/http-mcp-contracts.md:580`). A decision on cached-record encryption is open.
- **Existing mobile persistence.** Template import and request mutation already persist domain state in AsyncStorage (Facts 2). A local-state layer must decide whether to absorb them.

### Adapter hygiene

- **Transaction setup has a race in principle.** `inIndexedStore` (`apps/mobile/src/platform/capture/indexed-db.web.ts:32-62`) creates the transaction and issues the request inside `tryPlatform` (`:45-47`). It attaches `oncomplete` and `onabort` in a later Effect step (`:49-59`). Effect's runtime can yield to the scheduler between steps. If it yields before the listeners attach, the completion event can fire unobserved, and the Effect never resumes. Not reproduced. Creating the transaction and attaching its handlers in one synchronous step closes it. The new adapter should follow that rule.
- **Transactions must not span network I/O** (Facts 7). Read, call the network outside any transaction, then write in a new transaction.
- **The unlocked fallbacks.** `capture-storage.web.ts:52-53` runs work unlocked when Web Locks is missing, and `request-intent.ts:42` returns `undefined`, which falls back to the in-process lock at `request-intent-store.ts:128`. The save compare-and-set (`capture-storage.web.ts:38-48`) still rejects stale writes without a lock, so the lock serialises work but does not protect data (inference).

### Migration inventory (planning, not implementation)

- Raw requests to move behind the store: 9 sites in 8 web files (Facts 2).
- Pages importing `effect/http/*`: `page/public/android.etsx`, `page/settings/settings.ts`, `page/records/shared.etsx`.
- WebMCP tools calling `KvitbitApi` directly: `webmcp/tools.ts:166-167,247`.
- Browser storage to move to a KeyValue port: `app/prefs.ts`, `app/last-workspace.ts`, `app/report-export.ts`, `app/notifications.ts:110,177`, and `page/public/onboarding.etsx:36,218,229,238`.
- Cookies `kb_prefs` and `kb_last_ws`: the server reads them during SSR (`entry-server.ts:62,71`), so moving the preferences or last-workspace store changes server rendering too.
- Mobile raw `fetch` to route through the store: the call sites listed in Facts 2.
- Mobile domain state in AsyncStorage: `features/documents/template-import.ts`, `features/documents/request-mutation.ts`, `features/reports/data-export.tsx`.
- Demo fetch override (`demo/router.ts:133-152`): keep it, but make it a store fake.

## Not verified

- **Nothing was executed.** No Biome, GritQL, `effect-tsgo`, `tsc`, `bun test`, knip or TLC run. Every rule and config sketch is unverified until it is added to `lint/lint-rules.test.ts` and run.
- **Biome `noRestrictedGlobals`:** the rule group, the full option schema and the default level come from a search snippet (https://biomejs.dev/linter/rules/no-restricted-globals), not the rule page.
- **Biome `noRestrictedImports`:** `importNames`, `allowImportNames`, `importNamePattern` and 2.2.0 availability come from a search snippet (https://biomejs.dev/linter/rules/no-restricted-imports/). Whether `group` matches relative specifiers is unverified.
- **Whether `globalFetch` or `noRestrictedGlobals` flags value references** such as `globalThis.fetch` (`browser.ts:35`) is unknown.
- **Whether `Effect.serviceOption` keeps `R` unchanged for `KvitbitApi`** in effect@4.2.0. The repo states this for `RequestOutcome` (`ports.ts:294-297`); confirm in the declarations.
- **Whether ui-port can reach `fetch`** through ambient Bun types is an inference. A typecheck spike would settle it.
- **CardDAV `getctag` semantics** come from the SQL in `store.ts:71-77`. They have not been run against a database.
- **Server retention of `Idempotency-Key`** and the `RequestOutcome` replay window are not verified.
- **MCP streaming:** whether the MCP transport library ever sends server messages over SSE. App code does not.
- **Safari storage policy.** The cap and its exemptions come from 2020-to-2023 sources, read as search snippets. Current (2026) behaviour, and whether `navigator.storage.persist()` exempts a browser tab, were not settled. The WebKit documentation and source were not read.
- **IndexedDB timing under Effect.** The race in Adapter hygiene needs a spike, not reasoning alone.
- **External pages not opened:** the MDN, web.dev, caniuse, SQLite, INRIA and Ink & Switch pages were not read in full. The W3C mailing-list discussion of auto-commit was not read.
- **SQLite on OPFS** was not spiked. CRDT and local-first essay details beyond the search summaries were not checked.
- **Tool version drift:** `apps/web/package.json:12` runs `effect-tsgo tsc@7.1.0-beta`, while `:43` pins `typescript` 6.0.2. Not analysed.
- **Mobile PWA runtime behaviour** under the proposed layers is not exercised.
- **Usage counts** (`rg -l` file matches) show where a word or import appears, not how it is used. The exception is the `request(` line count, which counts text matches and may include comments.

## Sources

Repository citations are inline throughout. External sources, all found by WebSearch (standard mode) and read as snippets only:

- MDN, IDBTransaction: https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction
- MDN, IDBTransaction.commit(): https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction/commit
- W3C TAG design review #316, IndexedDB explicit commit API: https://tag-github-bot.w3.org/gh/w3ctag/design-reviews/316
- web.dev, storage for the web: https://web.dev/articles/storage-for-the-web
- MDN, Web Locks API: https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API
- caniuse, navigator.locks: https://caniuse.com/mdn-api_navigator_locks
- web-features explorer, Web Locks: https://web-platform-dx.github.io/web-features-explorer/features/web-locks
- W3C, Web Locks API: https://www.w3.org/TR/web-locks/
- Ink & Switch, local-first software: https://inkandswitch.com/local-first/
- University of Cambridge repository, accepted version: https://www.repository.cam.ac.uk/handle/1810/297581
- SQLite Wasm, persistence: https://sqlite.org/wasm/doc/trunk/persistence.md
- Shapiro et al., INRIA RR-7687 (HAL): https://hal.archives-ouvertes.fr/inria-00609399v1
- Shapiro et al., SSS 2011 copy: https://www.cs.tufts.edu/~nr/cs257/archive/marc-shapiro/CRDTs_SSS-2011.pdf
- Biome, noRestrictedGlobals (snippet): https://biomejs.dev/linter/rules/no-restricted-globals
- Biome, noRestrictedImports (snippet): https://biomejs.dev/linter/rules/no-restricted-imports/
