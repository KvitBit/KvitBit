---
name: verify-web-tea
description: >-
  Run the Tier 2 checks for Kvitbit's Effect UI web adapter. Use before merging
  changes to apps/web/src, the web entry or build configuration,
  packages/ui-port/src/theme, packages/ui-port/src/local, or the ADR-0014
  transport guards in biome.jsonc and lint/.
metadata:
  sync_commit: "c603068c79569b1ebd3a7557a80d499431cf16c8"
  bun: "1.4.4"
  node: "24.18.0"
  effect: "4.1.4"
  effect_ui_snapshot: "5f8b3576288a5aa3e69eaa8def155b17c76f1776"
  typescript: "6.0.2"
  biome: "2.6.8"
  fast_check: "4.11.0"
  vite: "8.3.8"
  playwright: "1.65.1"
  chromium: "159.0.8154.6"
  firefox: "159.0"
---

# Verify the Effect UI web adapter

## Coverage

The access test enumerates every route tag against signed-out, loading,
unavailable, signed-in member, and signed-in non-member sessions. Its
expected access table is independent of the production route gate. Seeded
property tests exercise route round trips, asynchronous reply sequencing,
and custom preference values.

The contrast test checks six built-in presets, six light/dark and contrast
variants, and 50 role pairs per variant. It computes luminance independently
and uses 4.5:1 for text and 3:1 for non-text controls. This measures the
resolved colors before browser compositing.

The TypeScript syntax scan inspects web code and tests for forbidden
dependencies and the page modules for imperative DOM access. It checks
static and dynamic imports, property access, and string-keyed access. It
is limited to the syntax in each file. Page side effects run in Commands
through Effect services. DOM reads inside Effect constructors are allowed. The
Send leak test checks that exports and function returns keep `Send` local to
rendering. See [ADR-0008](../../../docs/adr/0008-etsx-jsx-for-effect-ui-web.md)
for the lint and runtime guards.

The same scan covers every module under `apps/web/src` outside the
[ADR-0014](../../../docs/adr/0014-local-first-indexeddb-state.md) transport
allowlist (`transportAllowlist` in `tea-invariants.test.ts`; a parity test fails
when it differs from the `biome.jsonc` guards). It rejects transport and storage
globals (`fetch`, `XMLHttpRequest`, `indexedDB`, `caches`, `localStorage`,
`sessionStorage`, `BroadcastChannel`, `WebSocket`, `EventSource`), the same
names through `globalThis`, `window`, `self`, `top`, `parent` or `frames` and
chains of them, aliases and destructuring of those objects, `navigator.locks`,
`navigator.storage`, `navigator.sendBeacon`, and `HttpClientRequest` builders. Effect constructors give
no exemption for these. Names bound in an enclosing scope, declaration names and
type positions are not references to the globals.

`import-reachability.test.ts` walks runtime imports through relative paths,
workspace `exports`, barrels and `import()`, skipping `import type` and
`export type` and treating assets as leaves. An import it cannot resolve fails
the walk. It fails when a module under `apps/web/src/{page,ui,webmcp}` or
`packages/ui-port/src/local` reaches `packages/ui-port/src/api/transport` or any
module under `apps/web/src/local` (the whole directory is the sink, not only
`idb`; and, for the web sources, `app/shell-commands`), and
prints the import chain. `apps/mobile/src/features` is exempt until mobile
moves to `LocalStore`; a companion test fails once the exemption is no longer
needed. Fixtures prove a barrel re-export is caught.

`HtmlServer` smoke tests under `apps/web/test` render route groups in cs and
en.

Browser coverage lives in the root `e2e/` suite. Its Playwright flows in
`e2e/flows/*.pw.ts` run against a disposable preview deploy with a real
server, a Neon branch database, and a Mailpit SMTP sink, each flow with its
own synthetic users and Workspaces. `e2e/playwright.config.ts` maps flow ids
to projects, and `KVITBIT_E2E_FLOWS` selects them (`all` by default).
`apps/web` has no mock-server browser suite.
The typed API and server integrations have their own checks.

## Run

PR CI in `.github/workflows/ci.yml` already runs `bun install --frozen-lockfile`,
`lint`, `typecheck`, `test`, `build`, `test:static-mounts`, and `verify:formal`.
Rely on CI for those checks instead of running them locally.

Browser flows run in `.github/workflows/e2e-preview.yml`, which provisions
the preview stack, runs the requested flows, and tears the stack down. It is
dispatched by hand for a PR (`pr_number`, `flows`, `trigger: pr`) and posts the
`Kvitbit E2E` commit status. `.github/workflows/nightly.yml` dispatches it for
all flows on `main`.

Run the steps below locally only when debugging a web failure or recording a
Tier 2 verification commit:

1. Run the single failing test file under `apps/web` with `bun test <file>`, or
   `bun test apps/web` when a full Tier 2 run was requested.
2. If you need to verify the static bundle locally, run
   `bun run --cwd apps/web build` and confirm `dist/index.html` with its hashed
   assets, `dist/assets/brand`, and `dist/fonts`.
3. After changing the `e2e/` suite, run `bun run typecheck:e2e` and
   `bun run test:e2e-flows` for its helper and flow-selection tests.
4. To run browser flows locally, start the server and Mailpit, then select
   flows. `KVITBIT_E2E_BASE_URL` and `KVITBIT_E2E_MAILPIT_URL` default to
   `http://127.0.0.1:8080` and `http://127.0.0.1:8025`.

   ```sh
   KVITBIT_E2E_FLOWS=public-auth bun run e2e:preview
   ```

Record the product commit and tool versions after the suite passes. Keep
that record in a verification commit after the product changes.
[ADR-0005](../../../docs/adr/0005-formal-verification.md)

## Verification record

At `a69c3e4ef70f894e674e2619c4c1f911cfe0ddb5`, the ADR-0014 local store
(the `LocalStore` port and engine in `packages/ui-port/src/local`, the
IndexedDB, Web Locks and `BroadcastChannel` adapters in `apps/web/src/local`,
pages wired through `LocalStore`, and the four guard layers) passed
`bun run check:changed`, `bun test apps/web` (606 tests),
`bun test packages/ui-port` (516 tests), `bun run test:lint-rules`, and
`bun run verify:formal --check-digests`. The client and SSR builds produced
`dist/index.html`, `dist/assets/brand`, `dist/fonts`, and
`dist-ssr/entry-server.js`. Coverage and CRAP checks used Bun 1.4.2 and found
no new or regressed violations. The other checks ran on Bun 1.4.4 and
Node 24.18.0, with Effect 4.2.0 and Biome 2.6.9. No browser flows ran locally;
the `Kvitbit E2E` dispatch covers them.

At `a251bafc` (#413), visual feedback screenshots render the cloned page in
a window-sized SVG and crop with `drawImage`'s source rect, and lay out the
clone in the client box. `apps/web` has no browser suite, so a scratch
Playwright harness bundled `captureAreaScreenshot` from `8cc335bf`,
`5aec34a0`, and `a251bafc` with `bun build`. It captured a 69x42 tab under
a `min-[901px]` sidebar, a right-aligned block, and a `position: fixed`
block at 1896x1212 and DPR 1.5 and 2, at the top and scrolled. Chrome
155.0.8059.84 ran with classic 15px scrollbars; Firefox and WebKit ran from
Playwright 1.61.1. At `8cc335bf` the tab crop held none of the tab in any
engine. At `a251bafc` every crop held at least 97% of its target, with the
shortfall in antialiased edge pixels. At `5aec34a0`, Chrome's scrollbar
case held 89% and 62%. `bun run check:changed`, `bun test apps/web`,
`@kvitbit/web:typecheck`, and the `apps/web` client and SSR builds passed.

At `4dc759b3` (rebased cleanly from `ad55f2342ed0caf22f076cae1f12b35e08c5ac2e`
onto `origin/main`, dropping the retired `apps/web/e2e/feedback.spec.ts`
change), promoting the visual feedback host to a top-layer manual popover
registered with `@ui-sdk/core`'s `bindPersistentLayer`, accepting portaled
elements outside `#root` in `pageTarget`, and preserving open top-layer popovers
with their computed display and viewport geometry in cloned SVG screenshots
passed all 31 Playwright tests in `feedback.spec.ts` across desktop and mobile
Chromium before the #387 retirement (one worker on port 34288 with Playwright
1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0). `bun run
check:changed` (Biome, Crapload, `@kvitbit/web:typecheck`) and the `apps/web`
production client and SSR Vite builds passed.

On 2026-12-07 (#358), the `apps/web/e2e` mock-server Playwright suite and its
`e2e` script were retired in favour of the root `e2e/` preview flows. Earlier
records that cite `auth.spec.ts`, `smoke.spec.ts`, `feedback.spec.ts`, or other
`apps/web/e2e` specs describe that retired suite.

At `3e075e7db2e1745115710b5195f17ae1ed41e55f`, the expense list drop zone
opened the native file chooser from its padding and by keyboard in both
Playwright profiles. The regression test in `apps/web/e2e/smoke.spec.ts`
passed with Playwright 1.65.1, Chromium 159.0.8154.6, Node 24.18.0, and
Bun 1.4.4. The client and SSR builds and `bun test apps/web` passed.
`bun run check:changed` passed with Bun 1.4.2.

At `f1831f37fd04d6c0333dacedd4ecf0e793c3d952`, the row activation and
address book suites passed all 19 desktop and mobile cases with one worker on
port 34291. The client and SSR builds passed. A Chromium probe clicked the
filename of a completed expense capture and opened the expense editor. The
run used Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0.

At `c99e6a19f16dd3738036894ffa1334f490c20732`, whole-row activation passed
`bun run check:changed` and `bun test apps/web` (337 tests). The row activation
Playwright suite passed all 13 cases on desktop and mobile Chromium, using one
worker on port 34288. The client and SSR builds passed. The client build
contained hashed assets, `dist/assets/brand`, and `dist/fonts`. Browser probes
checked light and dark hover, keyboard focus, and plain, modified, and middle
clicks in Chromium 159.0.8154.6 and Firefox 159.0. The suite used Playwright
1.65.1, Bun 1.4.4, and Node 24.18.0. Coverage and CRAP checks used Bun 1.4.2
and found no new or regressed complexity violations.

The broader Playwright run before the Firefox selection fix reproduced the
cookieless PostHog payload assertion in both profiles. The same assertion
failed in both profiles on the untouched base `3a41a1e3`. Both runs recorded
unexpected browser and device fields in the payload.

The maintenance audit at `c603068c` recorded 330 passing web tests and 183 passing Playwright tests.

At `bf45471e4bbc199c9edd067ddc18c86c237860ae`, removing the separate `Select area`
button from the visual feedback toolbar so the single `Visual feedback` button
handles both element picking (click) and area screenshots (drag) passed all 29
Playwright tests in `feedback.spec.ts` across desktop and mobile Chromium (one
worker on port 34283 with Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4,
and Node 24.18.0). `bun run check:changed` (Biome, import cycles, Knip, Crapload,
`@kvitbit/web:typecheck`) and the `apps/web` production client and SSR Vite
builds passed.

At `8835b7ae78c43d69c35ca0cb6d022078b2fe9c8d`, clearing empty visual feedback
pins (single, multiple, at the pin limit, whitespace-only, and with an attached
area screenshot) on Close or Escape while preserving typed pin drafts and
area-only screenshot dismissal passed all 29 Playwright tests in
`feedback.spec.ts` across desktop and mobile Chromium (one worker on port 34199
with Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0).
`bun run crapload`, `bun run check:changed`, and the `apps/web` production
client and SSR Vite builds passed.

At `551e0883619440cb96fa820812637f49e2008fbe` (rebased cleanly from
`1e2455ada1561e9603021d01283a632fe0866182` onto `012bfa10d5c8`),
request-time SSR with Vite SSR bundle (`dist-ssr/entry-server.js`), in-process
session resolution, `kb_last_ws` cookie mirroring, and Phase 2 data preloading
for `/android`, `/i/:token`, and `/invite/:token` passed all 143 Playwright
cases across desktop and mobile Chromium (`auth.spec.ts`, `smoke.spec.ts`, and
`feedback.spec.ts`, 141 passed on port 34253 with one worker plus the 2
reminders layout cases and both desktop/mobile `dist-ssr` preloaded `/android`
cases verified on port 34255 using Playwright 1.65.1, Chromium 159.0.8154.6,
Bun 1.4.4, and Node 24.18.0). The new smoke test verifies compiled `dist-ssr`
preloaded `/android` HTML hydrates with in-place DOM node adoption, interactive
locale switching, zero console/page errors, and zero redundant
`/api/mobile/releases/latest` fetch. `bun run check:changed`, `bun run --filter
@kvitbit/web build` (client `dist/` + SSR `dist-ssr/`), `apps/web/test/ssr.smoke.test.ts`
(64 tests), and `apps/server/test/http` (78 tests) passed.

At `2a2a67e5` (rebased cleanly from `452da07bd7b3b1f1e0040d67ef5b782c362b92c5`
onto `origin/main`; PR CI passed on `97d954ff`), making the public header a
`@container` with progressive collapse (`Mark` below `500px`, full `Lockup` at
`500px+`, and `Account` icon + label at `580px+` with the `user` icon always
visible) and migrating component/page responsive breakpoints across
`apps/web/src` from viewport media queries to container queries passed all 115
auth, smoke, and feedback Playwright tests across desktop and mobile Chromium
(one worker on ports 34189 and 34190 with Playwright 1.65.1, Chromium
159.0.8154.6, Bun 1.4.4, and Node 24.18.0). The new smoke test verifies a
single-line public header with zero horizontal overflow at `432 × 809` and
`390 × 844`, full `Lockup` with icon-only Account at `540 × 809`, and full
`Lockup` plus Account text at `640 × 809`. `bun run check:changed`,
`bun run verify:formal --check-digests`, and the static web build
(`dist/index.html`, hashed assets, `dist/assets/brand`, `dist/fonts`) passed.

At `5a36432553bc219bc69dd5da5e52a41c670ab1f8` (rebased cleanly from `3f28e3e2`
onto `530f0ff0`), clearing the captured area
screenshot and pending comment when dismissing the visual feedback dialog via
Close or Escape (or removing the last pin or screenshot) passed all 27
Playwright tests in `feedback.spec.ts` across desktop and mobile Chromium (one
worker on port 34193 with Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4,
and Node 24.18.0). `bun run crapload`, `bun run check:changed`, and the
`apps/web` production Vite build passed.

At `dc9840e9f2cc36a7d63fcf0a9056db0a799fca81` (rebased cleanly from `b4cd0209`
onto `e5a35982`; PR CI passed on `05282b9c`), removing unused
`missingPipeableSignature:off` directives, converting remaining multi-arg
`view`, badge, `withAttributes`, `assertActionOwner`, and `renderActions`
exports to `Fn.dual`, moving `App = makeApp()` out of `apps/web/src/main.etsx`
into test support, and narrowing `packages/effect-ui-jsx/src/runtime.ts` to a
single `next-line` directive on `comp` passed all 137 Playwright cases across
desktop and mobile Chromium (`auth.spec.ts`, `smoke.spec.ts`, and
`feedback.spec.ts`) with one worker on port 34191 (136 passed on the initial
pass; the mobile reminder-checkbox layout flake passed 4/4 on re-run on port
34192; Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0).
`bun run check:changed` (Biome, Crapload, all 12 workspace typechecks, scripts
and formal typechecks), `bun run --filter @kvitbit/effect-ui-jsx test`,
`bun test apps/web` (270 tests), `bun run knip:check`,
`bun run verify:formal --check-digests`, and the `apps/web` production build
(`dist/index.html`, hashed assets, `dist/assets/brand`, and `dist/fonts`)
passed.

At `50a05b87ba3c17a49cc57819a345395cd87d04ee` (rebased from `7c4380f3` onto
`2be216e4`), the change that sends a signed-in visitor of `/` to their
dashboard passed all 133 Playwright cases. The run covered desktop and mobile
Chromium (`auth.spec.ts`, `smoke.spec.ts`, `feedback.spec.ts`) with one worker
on port 34231, using Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and
Node 24.18.0. `bun run check:changed` and `bun test apps/web` (261 tests)
passed. The web production build passed and emitted `dist/index.html`, hashed
assets, `dist/assets/brand`, and `dist/fonts`. The new smoke cases verified
four behaviours:
- A cold signed-in `/` is replaced by `/w/novak-design`. Back returns to the
  previous page and Forward to the dashboard.
- In-app navigation to `/` and the public brand link open the remembered
  `jana-osvc` Workspace.
- A viewer with no Workspace goes to `/onboarding`.
- A signed-out `/` answers 200 and shows Landing with no busy state.

At `6e64bb6d809374c3e26ecbb44625ba98402b2faa` (rebased cleanly from `126ed401`
onto `fa4cec2f`, aligning `SkeletonTabs` with PR #104's `overflow-y-hidden`
tab bar), the route-matched session splash and layout-matched page
loading skeletons passed all 103 Playwright cases across desktop and mobile
Chromium (`auth.spec.ts`, `smoke.spec.ts`, and `feedback.spec.ts`) on `126ed401`
(one worker on port 34183 with Playwright 1.65.1, Chromium 159.0.8154.6, Bun
1.4.4, and Node 24.18.0; re-verified the Dashboard skeleton and sticky bottom
nav smoke cases after rebase) and passed PR CI (`check`, `coverage`,
`static-mounts`, `formal`, `changes` on `c32d4628`). The web production build
passed and emitted `dist/index.html`, hashed JavaScript and CSS chunks,
`dist/assets/brand`, and `dist/fonts`. `bun run check:changed`,
`bun run knip:check`, `bun run verify:formal --check-digests`, and
`apps/web/test/app/route-skeleton.test.ts` passed.

At `52fd72051d2b2980902f4a69244f2e76cd5fe235` (rebased cleanly from `b48b0a54`
onto `595a1a44`), adding area-selection screenshot capture to the visual
feedback tool passed all 25 Playwright tests in `feedback.spec.ts` across
desktop and mobile Chromium (one worker on port 34189 with Playwright 1.65.1,
Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0), verifying live area
selection, non-empty rendered PNG pixels, screenshot-only and pin+screenshot
submissions, drag-to-capture from picking mode, removal, Escape cancellation,
and Czech labels. `bun run crapload`, `bun run check:changed`, and the
`apps/web` production Vite build passed.

At `d9347ef0d0a233dcc939f479e6607fe139e6f11d` (rebased cleanly from `d77ace9b`
onto `54b777bb`), standardizing `Card` vertical flex spacing, adding `CardActions`
footers across form cards, and moving remaining inline field buttons into
`TextField.action` passed all 115 auth, smoke, and feedback Playwright tests
across desktop and mobile Chromium (one worker on port 34207 with Playwright
1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0; re-verified all 18
card form actions, profile header, appearance Apply, and inline segmented
control cases on port 34209 after rebase). `bun run check:changed`, `bun test
apps/web`, and `bun run verify:formal --check-digests` passed, and the static
build emits `dist/index.html`, hashed assets, `dist/assets/brand`, and
`dist/fonts`.

At `cbaf8c4b` (rebased cleanly from `84e21674f27756eb59ec4616764de0df389cea32`
onto `622acf93`), the `/android` release state fix and `com.kvitbit.app`
updates passed all 113 Playwright cases across desktop and mobile Chromium
(`auth.spec.ts`, `smoke.spec.ts`, `feedback.spec.ts`). The run used one worker
on port 34199 with Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and
Node 24.18.0. The web production build passed and emitted `dist/index.html`,
hashed assets, `dist/assets/brand`, and `dist/fonts`. The new `/android` smoke
case verified that HTTP 404 renders the unpublished notice without the error
alert, HTTP 200 renders release metadata and download links for
`com.kvitbit.app`, and HTTP 503 renders the error alert with `Try again`.

At `9235f52e` (rebased from `33027e4e` onto `595a1a44`; the smoke spec conflict
kept main's new button-label patterns beside `apiKeysTabPattern`; re-verified the
tab bar cases on port 34308). Earlier, at `33027e4e` (rebased from `c1054f0c` onto `54b777bb`; the smoke spec conflict
kept main's `/android` test beside the tab bar test; re-verified the tab bar
cases on port 34307). Earlier, at `c1054f0c` (rebased from `acc1f8a9` onto
`622acf93`; re-verified on port 34306), and at `acc1f8a9` (rebased from `528a9829` onto
`ee8758c2`; the smoke spec conflict kept main's manifest and sticky bottom
navigation tests beside the new tab bar test), preserving tab bar horizontal
scroll across route remounts (`SyncTabsScroll`) and removing vertical overflow
on `ui-tabs-list` passed all 115 auth, smoke, and feedback Playwright tests
across desktop and mobile Chromium (one worker on port 34305 with Playwright
1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0). The smoke test
requires `scrollLeft` after a tab click to stay within 1px of the offset before
it; with the restore step removed it fails by 258px. The web unit suite passed
all 251 tests across 29 files, `bun run check:changed` passed, and
the static build contains `dist/index.html`, hashed assets, `dist/assets/brand`,
and `dist/fonts`.

At `6c6f24e4e2322ebdf843345a48da139ff87757b2` (rebased from `f614d013` onto
`8750cd8c`, keeping both new `account.test.ts` cases), the `/account/profile`
App language dropdown change passed `bun run check:changed` (Biome format/lint,
Crapload, `@kvitbit/web:typecheck`, and `apps/web/test/settings/account.test.ts`
with 12 passing tests) and all 113 Playwright cases across desktop and mobile
Chromium (`auth.spec.ts`, `smoke.spec.ts`, `feedback.spec.ts`). The run used one
worker on port `34217` with Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4,
and Node 24.18.0. The production web build (`bun run --cwd apps/web build`)
passed and included `dist/index.html`, hashed JS/CSS assets, `dist/assets/brand`,
and `dist/fonts`.

At `450661ede06a77b332c85b70df20e45bc2828fae`, moving `[data-slot="bottom-nav"]`
into the workspace main column with `sticky bottom-0` after `<main class="grow">`
and updating mobile page bottom padding from `pb-24` to `pb-8` passed all 113
auth, smoke, and feedback Playwright tests across desktop and mobile Chromium
(one worker on port 34185 with Playwright 1.65.1, Chromium 159.0.8154.6, Bun
1.4.4, and Node 24.18.0). The new smoke test verifies `position: sticky` and
`bottom: 0px`, bottom viewport pinning at scroll top and on short viewports
(`830 × 1400`), and bottom clearance above the navigation bar on `/w/novak-design/more`
at `830 × 718` and `390 × 844`. `bun run check:changed`, `bun test apps/web`,
`bun run verify:formal --check-digests`, and the static web build
(`dist/index.html`, hashed assets, `dist/assets/brand`, `dist/fonts`) passed.

At `b5e21a200a785f55492f84169869fbb4afd3a9f0` (rebased cleanly from `84c2d02e`
onto `6d49b48a`), making the web manifest installable (`id`, `start_url`,
`scope`, and root `/manifest.webmanifest` with `no-cache` headers) and
normalizing `/app` to `/app/` passed all 109 auth, smoke, and feedback
Playwright tests across desktop and mobile Chromium (one worker on port 34185
with Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0;
re-verified the manifest and brand-mark smoke cases after rebase). `bun run
check:changed` and `bun run formal:digests` passed, and the static build emits
`dist/index.html`, `dist/manifest.webmanifest`, hashed assets,
`dist/assets/brand/kvitbit-mark-{light,dark}.svg`, and `dist/fonts`. Chrome CDP
`Page.getInstallabilityErrors` reported zero errors and `beforeinstallprompt`
fired on `/`, `/android`, `/app/`, and `/app` served through `StaticRoutesLive`.

At `afae634d24900f917cacbcad1b49a8ddd10d021d`, switching `Mark` and the Vite
brand asset copy to the fixed-ink `kvitbit-mark-light.svg` and
`kvitbit-mark-dark.svg` optical masters passed all 109 auth, smoke, and
feedback Playwright tests across desktop and mobile Chromium (one worker on
port 34203 with Playwright 1.65.1, Chromium 159.0.8154.6, Bun 1.4.4, and Node
24.18.0). The new workspace header brand mark test verified rasterized `#FAFAFA`
ink in system dark and explicit dark modes and `#111111` ink in explicit light
mode at `830 × 718` desktop and `390 × 844` mobile. The web unit suite passed
all 249 tests across 29 files, `bun run check:changed` and
`bun run --filter @kvitbit/web lint` passed, and the static build emits
`dist/index.html`, hashed assets, `dist/assets/brand/kvitbit-mark-{light,dark}.svg`,
and `dist/fonts`.

At `f92450d5bb5db5693fef9cb16505fa654160b0ab` (rebased cleanly from `c978828f`
onto `9e4ecc6e`), moving the Save profile button into the Profile card header
passed all 105 auth, smoke, and feedback Playwright tests across desktop and
mobile Chromium (one worker on port 34199 with Playwright 1.65.1, Chromium
159.0.8154.6, Bun 1.4.4, and Node 24.18.0; re-verified the 4 `account profile
layout` cases on port 34198). The web unit suite passed all 247 tests across 29
files, `bun run check:changed` passed, and the static build contains
`dist/index.html`, hashed assets, `dist/assets/brand`, and `dist/fonts`.

At `9f34b7d7fe0718ede838ec23f5890f5dda43e455`, the appearance custom colour
`Apply` alignment fix passed all 103 Playwright cases across desktop and
mobile Chromium (`auth.spec.ts`, `smoke.spec.ts`, `feedback.spec.ts`). The
run used one worker on port 34195 with Playwright 1.65.1, Chromium
159.0.8154.6, Bun 1.4.4, and Node 24.18.0. The web production build passed
and emitted `dist/index.html`, hashed assets, `dist/assets/brand`, and
`dist/fonts`. The new smoke case verified that `#kb-account-seed` and the
`Apply` button stay aligned on the same row at `830 × 718` desktop and
`390 × 844` mobile across hint and invalid-hex error states, while label
clicks still focus the input.

At `1f06017e2f2ab1c8233a2e34c635ba08414aca46`, the Action and Send
migration passed all 101 Playwright cases across desktop and mobile
Chromium. The run used one worker on port 34182 with Playwright 1.65.1,
Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0. The web production
build passed and included the static entry, hashed assets, brand assets,
and fonts. Server-rendered HTML matched main on the sampled routes.
The new-expense route generated a fresh idempotency key in its hydration
state. The other sampled hydration states matched.

At `5cc565003a2dbaabb860d264f93c23eabaec8d00`, the Tailwind CSS v4 + CVA + `cn`
web migration and Uniwind mobile migration passed PR CI on `15f4d712` (`check`,
`static-mounts`, `formal`, and `changes`), including `@kvitbit/ui-port`,
`@kvitbit/web`, and `@kvitbit/mobile` lint, typecheck, unit tests, and
production builds. The static web build contains `dist/index.html`, hashed
JavaScript and Tailwind CSS v4 output, `dist/assets/brand`, and `dist/fonts`.

The auth, smoke, and feedback Playwright suites (81 passed, 1 mobile-only skip)
passed on port `34197` with one worker across desktop and mobile Chromium
profiles. The suites verify Tailwind v4 + `@layer ui-sdk` layout parity across
stretched and inline `ui-segmented-control` bars, single-line sign-in labels in
English and Czech across Elegant and Cozy styles, onboarding step 4 series
ledger alignment and inline validation, zero-CLS auth human-check transitions,
SSR hydration reuse, theme mode/locale/style switching, and visual feedback
redaction on `[data-slot="share-url"]` and `[data-slot="form-grid"]`.

At `540c8ef4aff250f71ec6d7ffa172f9e7c8c3ff64`, the `@ui-sdk/core` and `@ui-sdk/web`
migration passed `apps/web` Biome checks, `apps/web` TypeScript typecheck, and all
223 tests across 23 `apps/web/test` files (including SSR hydration upgrade without
node replacement, `@ui-sdk/web/agent` discovery and control driving, and headless
`HtmlScene` address-paste splitting). The static build contains `dist/index.html`,
hashed JavaScript and CSS chunks for `@ui-sdk/web` primitives, the lazy feedback
chunk, the ALTCHA worker, `dist/assets/brand`, and `dist/fonts`.

The auth, smoke, and feedback Playwright suites (81 passed, 1 mobile-only skip)
passed on port `34189` with one worker across desktop and mobile Chromium profiles.
The suites verify `ui-select` locale/mode switching and SSR hydration reuse,
`ui-checkbox` search filter preservation, `ui-segmented-control` container fill and
arrow-key navigation without focus loss on `/account/appearance`, `ui-dialog` Escape
dismissal, desktop `ui-menu` workspace switcher open/Escape/shortcut handling,
address-paste splitting on onboarding, cookieless pageviews, and stable auth submit
and status layout.

At the recorded product commit, the Playwright auth tests kept the submit
button in place when sign-in, sign-up, and password reset received a
no-challenge response. The sign-up test also covered validation and retry.
Before this change, the same measurements found 28 to 54 pixels of movement
and the sign-up validation error replaced the status node.

The auth, smoke, and feedback suites passed in desktop and mobile Chromium
with one worker on port `36000`. Biome checks on the edited files, the web
and mobile typechecks, the targeted web and mobile auth tests, and the formal
digest check passed.

At `0fd105ebb0533916112db09d3f035ae3d0ac476b` (rebased cleanly from `3372918b`
onto `0f5643de`), the onboarding numbering overhaul passed Biome checks on the
edited files, `apps/web/test/public/consent-invite-onboarding.test.ts`, and
PR CI (`check`, `static-mounts`, `formal`, `changes` on `aeee3ec2`). The
lockfile was unchanged. The static build contained `dist/index.html`, hashed
JavaScript and CSS, `dist/assets/brand`, and `dist/fonts`. All 58 smoke and
feedback Playwright tests passed on `3372918b` on port `34183` with one worker
across desktop and mobile Chromium profiles. The smoke suite verifies the
redesigned `/onboarding?step=4` numbering ledger and document defaults layout
in English and Czech, including per-row alignment, independent live number
previews, inline validation, and zero horizontal overflow.

At `27555299dca87058231afdf2872b9c247091a1d9`, the address paste change passed
Biome checks on all edited files and targeted unit tests for `packages/ui-port`
(`address.test.ts`), `apps/web`
(`consent-invite-onboarding.test.ts`, `settings.test.ts`, `contacts.test.ts`,
`tea-invariants.test.ts`), and `apps/mobile` (`onboarding-screen.test.tsx`).
The lockfile was unchanged. The static build contained `dist/index.html`,
hashed JavaScript and CSS, the ALTCHA worker, `dist/assets/brand`, and
`dist/fonts`. All 58 smoke and feedback Playwright tests passed on port
`34187` with one worker across desktop and mobile Chromium profiles,
covering single-line and multiline address paste splitting on `/onboarding`,
preservation of non-empty fields, and pass-through of single-part pastes.

At `383766ac036a7dfe79ace530bcd508e3c32c3740`, the segmented control change
passed root lint and typecheck, all 183 web tests, and the formal digest
check. The lockfile was unchanged. The static build contained
`dist/index.html`, hashed JavaScript and CSS, brand assets, and fonts.
All 56 smoke and feedback tests passed on port `34181` with one
worker across desktop and mobile Chromium profiles. The smoke suite covers
stretched and inline segmented controls in English and Czech, including
equal-width sign-up options, single-line sign-in labels, and word fit in a
220 px appearance field.

At `204841bb3f0dafd505530b8d4456947b134a3d5a`, the frozen install, root lint
and typecheck, and formal digest check passed. Targeted unit tests passed for
`packages/ui-port`, `apps/web`, and `apps/mobile` auth screens
(`apps/mobile/src/features/auth/auth-screens.test.tsx`). The static web
build contains `dist/index.html`, hashed JavaScript and CSS, the ALTCHA
worker, `dist/assets/brand`, and `dist/fonts`.

The smoke and feedback Playwright suites (46 tests) passed on port `34191`
with one worker across desktop and mobile Chromium profiles. The smoke suite
verifies that `/sign-in` renders concise method selector labels on a single
line without overflow in both English and Czech across Elegant and Cozy
styles while keeping the full passkey action label on the submit button.

At `95fdee1c534309442ab9ab8923a4bab1dbf7e800`, the feedback shortcut passed the frozen
install, root lint and typecheck, `bun test apps/web`, and the formal digest
check. The static build contained the lazy feedback chunk, ALTCHA worker,
hashed JavaScript and CSS, brand assets, and Fontshare TTFs.

The smoke and feedback Playwright suites passed on port `47683` with one
worker across desktop and mobile Chromium profiles. The feedback suite
checks that verified owners can pin elements, retry a submission, and
receive its issue link. It checks that non-owners skip the picker chunk,
that pins omit private links and entered form values, and that signing
out removes the picker. A failed mount restores browser diagnostics.
The selector unit test declines a pin when its bounded path matches
multiple elements.

The shortcut tests exercise `k` toggling, editable fields including the
shadow DOM composer, pending submission, the pin limit, pathname changes,
and listener removal on sign-out. The desktop workspace switcher still
responds to Ctrl+K and Cmd+K.

At `c54559c3a9ab795c44f08d4584e6a28c88074466`, Chromium and Firefox
loaded all bundled fonts without console warnings.
The app's static router served the new font URLs as `font/ttf` with immutable
cache headers. OpenType Sanitizer 9.2.0 reported zero warnings. FontTools
4.69.1 confirmed the replacements preserve every character mapping and
glyph advance width.

At `a32fdfebef4c5444c76a7989ba59cbc3a3501f3b`, the integrated Effect UI JSX
page migration passed the auth, smoke, and feedback suites on desktop and
mobile Chromium. Playwright 1.65.1 ran all 97 tests with one worker on port
34181 using Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0. The hydration
tests verified server-rendered node reuse and handling input through the
production browser entry. The production build contains `dist/index.html`,
hashed JavaScript and CSS, brand assets, and fonts.

At `1352cdb562663eb278d6d1ebeeee686d062addde`, the upstream JSX reconciliation
and Card prop cleanup passed all 97 auth, smoke, and feedback tests on desktop
and mobile Chromium. Playwright 1.65.1 ran with one worker on port 34182 using
Chromium 159.0.8154.6, Bun 1.4.4, and Node 24.18.0. The suite exercised
server-rendered shell node reuse, input through the production entry, and
keyboard navigation through the workspace menu.
