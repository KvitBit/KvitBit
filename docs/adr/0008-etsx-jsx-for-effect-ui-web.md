# Use standard `.tsx` with `@jsxImportSource` for Effect UI views (supersedes `.etsx`)

**Status:** Superseded on 2026-12-18 (originally accepted 2026-11-28 as `.etsx` + TypeScript 7.1 content mapper).

## Supersession decision

Web views now use standard `.tsx` files with TypeScript's automatic JSX transform (`"jsx": "react-jsx"` and `"jsxImportSource": "@kvitbit/effect-ui-jsx"`, plus file-level `/** @jsxImportSource @kvitbit/effect-ui-jsx */` pragmas so Bun resolves JSX identically from any working directory).

### Why `.etsx` was retired

The `.etsx` content mapper existed solely to preserve per-expression Effect service requirements (`R`) through JSX syntax via TypeScript 7.1 beta's `--runExternalCode` content mapper protocol. An audit of `apps/web/src` showed:

- Every `Mount.make` in `apps/web/src` has `R = never`.
- Every `PageDefinition.view` returns `Markup` (`R = never`).
- Stateful `@effect/ui` components with `handle={h}` are never rendered through JSX in production web code.
- The only `R !== never` flowing through a view tree is the single `RoutePage -> Shell` boundary (`RunApi | PageServices`).

Maintaining a custom `.etsx` extension required shims across seven tools: `ts-content-mapper` and `tsc@7.1.0-beta --runExternalCode`, a custom Vite transform plugin, a Bun test preload (`bunfig.toml`), a Biome temporary `.tsx` mirror (`scripts/biome-etsx.mjs`), a Knip compiler hook, LCOV line remapping (`scripts/coverage.ts`), and a Crapload parser patch.

### Current contract

- [`@kvitbit/effect-ui-jsx`](../../packages/effect-ui-jsx) exports standard `./jsx-runtime` (`jsx`, `jsxs`, `Fragment`, `namespace JSX`) and `./jsx-dev-runtime` (`jsxDEV`, `Fragment`, `namespace JSX`). Both delegate to `./runtime` and re-merge `react-jsx`'s third `key` argument back into `props`.
- `JSX.Element` is `View.Content<Action>` (`R = never`). Intrinsic `onMount` and `use` props also require `R = never`, so Effect service requirements can never be silently erased by JSX.
- The single `RoutePage -> Shell` `R` boundary is isolated in [`apps/web/src/app/shell-frame.ts`](../../apps/web/src/app/shell-frame.ts), which composes the `RunApi | PageServices` containers through `tag(...)` from `@kvitbit/effect-ui-jsx/runtime`.
- Custom element bindings in [`apps/web/src/ui/sdk.ts`](../../apps/web/src/ui/sdk.ts) are wrapped with `wrapCustomElement(...)` into callable JSX components that retain `.binding` for typed test helpers (`fireElement`).
- `apps/web` uses standard `effect-tsgo tsc`, native Biome linting/formatting, native Vite/Rolldown JSX compilation, native Bun test loading and coverage, native Knip discovery, and unpatched Crapload.
- `apps/mobile/tsconfig.json` declares `"jsxImportSource": "react"` explicitly to stay isolated from the web JSX runtime.

### Preserved invariants and `Send<Message>` envelope

- JSX builds markup carrying opaque `Action` envelopes created by `createSend(owner)(message)`: `{ readonly [ActionEnvelope]: true; readonly owner: symbol; readonly message: unknown }`. Because ownership lives on the value envelope rather than a `WeakMap<object, symbol>`, primitives, `null`/`undefined`, and frozen singleton messages are owned without mutating the payload or colliding across components.
- Roots and pages create a typed `Send<Message>` via `createSend`, adapt views at boundaries with `renderActions`, and verify/unwrap incoming messages synchronously at the `update` boundary with `unwrapActionFor(owner, message)` (passing unstamped command/subscription messages through unchanged while rejecting foreign-owner envelopes).
- `lint/no-leaked-send.grit`, [`send-leaks.test.ts`](../../apps/web/test/verify/send-leaks.test.ts), and runtime `unwrapActionFor` / `assertActionOwner` keep `Send` local to rendering.
- `lint/no-non-jsx-effect-ui.grit` rejects raw `h` builder access in `apps/web/src`.
- `reflectCustomAttributes` attaches scalar HTML attribute reflection metadata directly onto the custom-element binding descriptor via `ReflectedAttributes` (no module-global `WeakMap`) so SSR reflects initial attributes alongside custom-element properties for hydration.
- Child component framework options (`handle`, `key`, `onEmit`, `onFailure`, `fallback`, `slots`) are separated at the type level from component `props`, preventing silent collisions when a child component declares props with those names.
- `<style>` and `<object>` are declared as native JSX intrinsic tags in `@kvitbit/effect-ui-jsx/runtime`.
- Relative imports in `apps/web` use standard extensionless specifiers (`moduleResolution: "bundler"`).
