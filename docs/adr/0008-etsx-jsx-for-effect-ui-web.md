# Use .etsx JSX for Effect UI views

Accepted 2026-11-28.

[ADR-0006](0006-effect-ui-web-adapter.md) puts rendering and state transitions in Effect UI. Its HTML builder types carry message types, child events, and Effect service requirements through the view. The web app can use JSX syntax and retain those types by compiling JSX to calls on the builder associated with each view.

## Compiler and runtime

Use `.etsx` for web modules that contain Effect UI JSX. The TypeScript 7.1 content mapper in [`@kvitbit/effect-ui-jsx`](../../packages/effect-ui-jsx) lowers markup to typed calls and maps diagnostics back to the original prop or child. Vite, the Bun test preload, and Knip use the same transform.

Put JSX in a view or helper whose parameter list includes `h` or `_h`. Give helpers a typed HTML handle as their first parameter. The mapper uses the nearest enclosing function with such a parameter to supply the factory automatically. The generated calls return Effect UI nodes and children, so the view still renders state and sends intents through Effect UI. Use the explicit extension in relative imports and re-exports, for example `./view.etsx`. TypeScript and Bun require it for these modules.

Keep Bun test entry points in `.test.ts` and import `.etsx` modules from them. The root, web workspace, and JSX workspace each have a `bunfig.toml` that registers the test preload. Bun reads the local config when tests run from a workspace directory. The browser smoke suite passes `--preload @kvitbit/effect-ui-jsx/preload` to its separate Bun renderer.

Keep custom element bindings in a TypeScript module such as `kit.ts`. When a binding needs initial properties represented in server-rendered markup, call `reflectCustomAttributes` on it once and list the HTML attribute name for each scalar property to reflect. For example, `decorative: true` produces a presence attribute and `aria-hidden: false` produces the string `"false"`. The runtime also preserves the declared property values for hydration.

Web typechecking selects `tsc@7.1.0-beta` explicitly because the default compiler in the pinned Effect wrapper is 7.0.2. `--runExternalCode` allows the workspace mapper to run through Bun. Tests exercise the mapped TypeScript and Effect diagnostics against the production compiler settings.

## Lint and formatting

Biome 2.6.8 uses a fixed extension list. [`biome-etsx.mjs`](../../scripts/biome-etsx.mjs) copies `.etsx` content to matching `.tsx` paths in a temporary directory and runs Biome with the repository's config and GritQL rules. It disables VCS in the mirror, reports diagnostics under the real filenames, and copies formatter changes back on `format --write`. A real sibling `.tsx` file with the same stem would make the mirror ambiguous and is rejected.

Biome's cross-file rules have limited visibility through explicit `.etsx` imports. We accept that limitation and keep those rules enabled for the source Biome can resolve. [`check-import-cycles.mjs`](../../scripts/check-import-cycles.mjs) covers cycles across TypeScript and `.etsx` through relative runtime imports and re-exports. It skips type-only edges.

Root lint, formatting, and changed-file checks include the new extension. The pre-commit hook checks the staged snapshot, including any formatting it will write back to the index. Tailwind scans `.etsx` for classes, and the TEA syntax scan parses it as JSX.

Biome applies `lint/no-non-jsx-effect-ui.grit` throughout `apps/web/src`,
including mirrored `.etsx` files. It rejects builder member access on `h`
and `_h`, including literal keys and destructuring, and direct calls to
PascalCase components with either helper as the first argument. Helper
operations and bound-query state remain available. The PDF preview uses the shared `AttachmentObject` JSX component
because Effect UI's intrinsic vocabulary omits the HTML `object` element.
