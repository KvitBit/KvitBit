import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

interface RuleCase {
  readonly rule: string;
  readonly directory?: string;
  readonly extension?: "ts" | "tsx";
  readonly invalid: string;
  readonly valid: string;
  readonly additionalRules?: readonly string[];
}

const effectImport = 'import * as Effect from "effect/Effect";';
const runEffect = `${effectImport}\nEffect.runSync(work);`;
const aliasedEffectImport = 'import * as Fx from "effect/Effect";';
const rootEffectImport = 'import * as Lib from "effect";';

const ruleCases: readonly RuleCase[] = [
  {
    rule: "no-manual-provider-http",
    directory: "packages/adapters/src/fx",
    invalid: 'import * as Transport from "effect/http/HttpClient";',
    valid: 'import * as CnbClient from "./generated/client";',
  },
  {
    rule: "no-raw-aead",
    directory: "apps/server/src",
    invalid: 'export const alg = "AES-GCM";',
    valid:
      'import { sealAesGcm } from "@kvitbit/adapters/crypto"; export const run = () => sealAesGcm;',
  },
  {
    rule: "no-ip-range-policy",
    directory: "packages/adapters/src/webhook",
    invalid: 'import { BlockList as List } from "node:net"; export const list = new List();',
    valid: 'import { isIP } from "node:net"; export const check = isIP("1.1.1.1");',
  },
  {
    rule: "no-optional-service-lookup",
    directory: "apps/server/src",
    invalid: `${effectImport}\nexport const probe = Effect.serviceOption(BlobStorage);`,
    valid: `${effectImport}\nexport const probe = Effect.serviceOption(RequestOutcome);`,
  },
  {
    rule: "no-hidden-metadata",
    directory: "apps/server/src",
    invalid: 'export const hidden = Symbol.for("kvitbit/hidden");',
    valid:
      'export const setProp = (obj: Record<string, number>) => Object.defineProperty(obj, "a", { value: 1, enumerable: true });',
  },
  {
    rule: "no-wiring-config-read",
    directory: "apps/server/src/wiring",
    invalid: 'export const key = Config.String("API_KEY");',
    valid:
      'import type * as Config from "effect/Config";\nimport { BootRuntimeConfig } from "../config-contract";\nexport type Err = Config.ConfigError;\nexport const read = () => BootRuntimeConfig;',
  },
  {
    rule: "no-sql-in-handlers",
    directory: "apps/server/src/http/groups",
    invalid:
      'import * as SqlClient from "effect/sql/SqlClient";\nexport const db = () => SqlClient;',
    valid:
      'import { CliAuthService } from "../../auth/cliAuthService";\nexport const svc = () => CliAuthService;',
  },
  {
    rule: "no-leaked-send",
    directory: "apps/web/src",
    invalid: "const alias = send;",
    valid: "const action = send(message);",
  },
  {
    rule: "no-create-send",
    directory: "apps/web/src",
    invalid: "createSend(owner);",
    valid: "send(message);",
  },
  {
    rule: "no-non-jsx-effect-ui",
    directory: "apps/web/src",
    invalid: "UiButton(h);",
    valid: "renderReport(h, data); other.div(); h[0]; Button(data, h);",
  },
  {
    rule: "no-bare-promises",
    invalid: "Promise [ 'all' ] ( [a] );",
    valid: 'export const run = Effect.all([work], { concurrency: "unbounded" });',
  },
  {
    rule: "no-chained-type-assertions",
    invalid: 'export const value = ("text" as unknown) as number;',
    valid: 'export const value = "text" as const;',
    additionalRules: ["no-known-value-widening"],
  },
  {
    rule: "no-conditional-empty-object-spread",
    invalid: "export const config = { ...base, ...(flag ? { limit: 1 } : {}) };",
    valid: "export const config = flag ? { ...base, limit: 1 } : base;",
  },
  {
    rule: "no-noop-element-ternary",
    extension: "tsx",
    invalid:
      "export const View = ({ show }: { show: boolean }) => <div>{show ? <span /> : null}</div>;",
    valid:
      "export const View = ({ show }: { show: boolean }) => <div>{show && <span />}<Card actions={show ? [<span />] : []} /></div>;",
  },
  {
    rule: "no-direct-effect-runs",
    invalid: 'import * as Fx from "effect/Effect"; export const result = Fx.runSyncExit(work);',
    valid: `${effectImport}\nexport const result = Effect.map(work, (item) => item.id);`,
  },
  {
    rule: "no-direct-process-env",
    invalid: "export const value = process['env'].NODE_ENV;",
    valid: 'export const value = Config.string("NODE_ENV");',
  },
  {
    rule: "no-raw-transport",
    directory: "apps/web/src/page",
    invalid: "export const storage = () => window.localStorage;",
    valid: "export const storage = (window: { localStorage: string }) => window.localStorage;",
  },
  {
    rule: "no-transport-lookup",
    directory: "apps/web/src/page",
    invalid: `${aliasedEffectImport}\nexport const client = Fx.serviceOption(Api.KvitbitApi);`,
    valid: `${effectImport}\nexport const store = Effect.serviceOption(LocalStore);`,
  },
  {
    rule: "no-ui-port-testing-in-prod",
    directory: "apps/web/src/page",
    invalid: 'export { LocalEngineTesting } from "@kvitbit/ui-port/testing";',
    valid: 'export { LocalStore } from "@kvitbit/ui-port/local";',
  },
  {
    rule: "no-mock-module-outside-testing",
    directory: "apps/mobile/src/features/documents",
    invalid: 'import { mock } from "bun:test"; mock.module("expo-router", () => ({}));',
    valid:
      'import { installExpoRouterStandIn } from "../../testing/expo-router-stand-in"; installExpoRouterStandIn();',
  },
  {
    rule: "no-direct-async-storage",
    directory: "apps/mobile/src/features/reports",
    invalid: 'import AsyncStorage from "@react-native-async-storage/async-storage";',
    valid: 'import { useKeyValueStorage } from "../../platform/key-value-storage";',
  },
  {
    rule: "no-app-browser-globals",
    directory: "apps/web/src/app",
    invalid: "export const cookie = () => document.cookie;",
    valid: "export const cookie = (document: { cookie: string }) => document.cookie;",
  },
  {
    rule: "no-known-value-widening",
    invalid: "export const data: object = { count: 1 };",
    valid: "export const data = { count: 1 } satisfies { count: number };",
  },
  {
    rule: "no-object-parameters",
    invalid: "export const id = (item: object) => item;",
    valid: "export const id = (item: { id: string }) => item.id;",
  },
  {
    rule: "no-repeated-computed-conditional-operand",
    invalid: "export const name = items[key] ? items[key].name : null;",
    valid: "const item = items[key]; export const name = item ? item.name : null;",
  },
  {
    rule: "no-runtime-typeof",
    invalid: 'export const valid = typeof input === "string";',
    valid: "export type Person = typeof Person.Type;",
  },
  {
    rule: "no-synchronous-subprocess",
    invalid: 'import { execFileSync as run } from "node:child_process"; run("git");',
    valid: 'export const git = ChildProcess.make("git", ["status"]);',
  },
  {
    rule: "no-direct-bun-spawn-or-stdio",
    directory: "infra/alchemy/src/release",
    invalid: 'export const run = () => Bun.spawn(["git"]);',
    valid:
      'export const hash = (text: string) => new Bun.CryptoHasher("sha256").update(Bun.stripANSI(text)).digest("hex");',
  },
  {
    rule: "no-passthrough-service-alias",
    directory: "packages/core/src/compose",
    invalid: "export const AliasLive = Canonical.pipe(Effect.service, Layer.effect(Alias));",
    valid:
      "export const MappedLive = Canonical.pipe(Effect.service, Effect.map((s) => ({ run: s.run })), Layer.effect(Target));",
  },
  {
    rule: "no-scripts-relative-workspace-imports",
    directory: "scripts",
    invalid: 'import { foo } from "../packages/core/src/index"; export const run = () => foo;',
    valid:
      'import { releasePrefix } from "@kvitbit/mobile/release/storage-layout";\nimport { helper } from "./helper";\nexport const run = () => [releasePrefix, helper];',
  },
  {
    rule: "no-throw-in-effect-modules",
    invalid: "export const run = () => { throw new Error('invalid'); };",
    valid: 'export const run = () => Effect.fail(Invalid.make({ code: "invalid" }));',
  },
  {
    rule: "no-try-catch",
    invalid: "try { perform(); } finally { cleanup(); }",
    valid: "export const run = Effect.ensuring(work, cleanup);",
  },
  {
    rule: "no-unknown-parameters",
    invalid: "export const inspect = (input: unknown) => input;",
    valid: "export const inspect = (cause: unknown) => Cause.die(cause);",
  },
  {
    rule: "no-unknown-type-aliases",
    invalid: "export type Item = unknown;",
    valid: "export type Item = typeof Item.Type;",
  },
  {
    rule: "no-unsafe-dictionary-type",
    invalid: "export type Dictionary = Record<string, unknown>;",
    valid: "export type Dictionary = Record<string, string | { count: number }>;",
  },
  {
    rule: "no-useless-alias",
    invalid: "const name = 'Anna'; const alias = name; console.log(alias);",
    valid: "let name = 'Anna'; const snapshot = name; name = 'Mila'; console.log(snapshot);",
  },
  {
    rule: "no-widen-then-assert",
    invalid: "const value: unknown = 1; export const number = value as number;",
    valid: "const value = 1; export const number = Number(value);",
    additionalRules: ["no-known-value-widening"],
  },
  {
    rule: "prefer-effect-fn",
    invalid: "export const run = () => Effect.gen(function* () { return yield* work; });",
    valid: 'export const run = Effect.fn("run")(function* () { return yield* work; });',
  },
  {
    rule: "prefer-effect-value",
    invalid: 'export const run = Effect.fn("load")(() => Effect.sync(read));',
    valid: 'Effect.sync(read).pipe(Effect.withSpan("x"));',
  },
  {
    rule: "prefer-effect-when",
    invalid: "export const run = flag ? work : Effect.void;",
    valid: "export const run = Effect.when(work, () => flag);",
  },
  {
    rule: "no-shape-in-symbol-names",
    invalid: "export interface LocalStoreShape { readonly id: string; }",
    valid:
      "export type Service = Context.Service.Shape<typeof Store>;\nexport const shape = theme.shape;",
  },
  {
    rule: "no-wildcard-reexport",
    invalid: 'export * from "./items";',
    valid: 'export { item } from "./items";\nexport * as Items from "./items";',
  },
  {
    rule: "design-system-classname-passthrough",
    directory: "apps/web/src/ui",
    extension: "tsx",
    invalid: 'export const Box = ({ class: cls }: { class?: string }) => <div class="p-2" />;',
    valid:
      'export const Box = ({ class: cls }: { class?: string }) => <div class={cn("p-2", cls)} />;',
  },
  {
    rule: "design-system-closed-variants",
    directory: "apps/web/src/ui",
    extension: "tsx",
    invalid: "export interface ButtonProps { readonly variant?: string; }",
    valid: 'export interface ButtonProps { readonly variant?: "primary" | "secondary"; }',
  },
  {
    rule: "design-system-icon-button-label",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid: 'export const View = () => <Button><Icon name="close" /></Button>;',
    valid: 'export const View = () => <Button aria-label="Close"><Icon name="close" /></Button>;',
  },
  {
    rule: "design-system-layout-only-classname",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid:
      'import { Card } from "../../ui/kit";\nexport const View = () => <Card class="bg-primary" />;',
    valid:
      'import { Card } from "../../ui/kit";\nexport const View = () => <Card class="mt-4 w-full" />;',
  },
  {
    rule: "design-system-no-boolean-variants",
    directory: "apps/web/src/ui",
    extension: "tsx",
    invalid: "export interface ButtonProps { readonly isPrimary?: boolean; }",
    valid: 'export interface ButtonProps { readonly variant?: "primary" | "secondary"; }',
  },
  {
    rule: "design-system-no-important",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid: 'export const View = () => <div class="!p-4" />;',
    valid: 'export const View = () => <div class="p-4" />;',
  },
  {
    rule: "design-system-no-inline-style",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid: 'export const View = () => <div style={{ padding: "8px" }} />;',
    valid: "export const View = ({ width }: { width: number }) => <div style={{ width }} />;",
  },
  {
    rule: "design-system-no-raw-values",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid: 'export const View = () => <div class="p-[13px]" />;',
    valid: 'export const View = () => <div class="p-3" />;',
  },
  {
    rule: "design-system-no-reach-in-selectors",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid:
      'import { Card } from "../../ui/kit";\nexport const View = () => <Card class="[&_span]:text-primary" />;',
    valid: 'import { Card } from "../../ui/kit";\nexport const View = () => <Card class="mt-4" />;',
    additionalRules: ["design-system-layout-only-classname"],
  },
  {
    rule: "design-system-no-rebuilt-primitives",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid: 'export const View = () => <button type="button">Save</button>;',
    valid: 'export const View = () => <Button type="button">Save</Button>;',
  },
  {
    rule: "design-system-no-template-classname",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid:
      "export const View = ({ extra }: { extra: string }) => <div class={`p-4 $" + "{extra}`} />;",
    valid:
      'export const View = ({ extra }: { extra: string }) => <div class={cn("p-4", extra)} />;',
  },
  {
    rule: "design-system-one-way-imports",
    directory: "apps/web/src/ui",
    extension: "tsx",
    invalid: 'import { x } from "../page/public/auth";\nexport const y = () => x();',
    valid: 'import { x } from "./styles";\nexport const y = () => x();',
  },
  {
    rule: "design-system-prefer-shorthand",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid: 'export const View = () => <div class="h-6 w-6" />;',
    valid: 'export const View = () => <div class="size-6" />;',
  },
  {
    rule: "design-system-semantic-tokens-only",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid: 'export const View = () => <div class="bg-red-500" />;',
    valid: 'export const View = () => <div class="bg-error" />;',
  },
  {
    rule: "design-system-wrapped-libraries",
    directory: "apps/web/src/page/public",
    extension: "tsx",
    invalid: 'import { createButton } from "@ui-sdk/web";\nexport const x = () => createButton();',
    valid: 'import type { ButtonProps } from "@ui-sdk/web";\nexport type X = ButtonProps;',
  },
  {
    rule: "mobile-design-system-closed-variants",
    directory: "apps/mobile/src/ui",
    extension: "tsx",
    invalid: "export interface BadgeProps { readonly tone?: string; }",
    valid:
      'export interface BadgeProps { readonly tone?: "neutral" | "error"; readonly size?: number; }',
  },
  {
    rule: "mobile-design-system-icon-button-label",
    directory: "apps/mobile/src/features/documents",
    extension: "tsx",
    invalid:
      'import X from "lucide-react-native/icons/x";\nexport const View = () => <Pressable onPress={close}><X /></Pressable>;',
    valid:
      'import X from "lucide-react-native/icons/x";\nexport const View = () => <Pressable accessibilityLabel="Close" onPress={close}><X /></Pressable>;',
  },
  {
    rule: "mobile-design-system-no-boolean-variants",
    directory: "apps/mobile/src/ui",
    extension: "tsx",
    invalid: "export interface ButtonProps { readonly isPrimary?: boolean; }",
    valid: 'export interface ButtonProps { readonly kind?: "filled" | "outlined"; }',
  },
  {
    rule: "mobile-design-system-no-inline-style",
    directory: "apps/mobile/src/features/documents",
    extension: "tsx",
    invalid: "export const View = () => <Box style={{ padding: 8 }} />;",
    valid: "export const View = ({ width }: { width: number }) => <Box style={{ width }} />;",
  },
  {
    rule: "mobile-design-system-no-raw-colors",
    directory: "apps/mobile/src/features/documents",
    extension: "tsx",
    invalid: 'export const accent = "#1F5FAF";',
    valid:
      'export const View = () => <TextField placeholder="#1D4ED8" color={theme.colors.primary} />;',
  },
  {
    rule: "mobile-design-system-no-rebuilt-primitives",
    directory: "apps/mobile/src/features/documents",
    extension: "tsx",
    invalid:
      'import { ActivityIndicator } from "react-native";\nexport const View = () => <ActivityIndicator />;',
    valid: 'import type { ModalProps } from "react-native";\nexport type X = ModalProps;',
  },
  {
    rule: "mobile-design-system-one-way-imports",
    directory: "apps/mobile/src/ui",
    extension: "tsx",
    invalid: 'import { x } from "../features/auth/auth-shell";\nexport const y = () => x();',
    valid:
      'import { useTheme } from "../theme/theme-provider";\nexport const y = () => useTheme();',
  },
  {
    rule: "mobile-design-system-semantic-tokens-only",
    directory: "apps/mobile/src/features/documents",
    extension: "tsx",
    invalid:
      'import { brandColors } from "@kvitbit/brand";\nexport const c = brandColors.inkOnDark;',
    valid: 'import type { MarkMaster } from "@kvitbit/brand";\nexport type M = MarkMaster;',
  },
  {
    rule: "mobile-design-system-wrapped-libraries",
    directory: "apps/mobile/src/features/documents",
    extension: "tsx",
    invalid: 'import Svg from "react-native-svg";\nexport const View = () => <Svg />;',
    valid: 'import type { Path } from "react-native-svg";\nexport type P = typeof Path;',
  },
  {
    rule: "no-dropped-error-argument",
    invalid: `${effectImport}\nexport const handled = work.pipe(Effect.catch(() => Effect.void));`,
    valid: `${effectImport}\nexport const handled = work.pipe(Effect.catch((error) => Effect.logError("work failed", error)), Effect.catchTag("NotFound", () => Effect.void));`,
  },
];

const serverEntryCases = Arr.map(["main", "migrate", "worker"], (entry) => ({
  file: `apps/server/src/${entry}.ts`,
  source: runEffect,
  rules: [],
}));

const scopeCases = [
  ...Arr.map(
    [
      `${effectImport}\nexport const a = work.pipe(Effect.catch(() => Effect.void));`,
      `${effectImport}\nexport const a = Effect.catch(work, (_err) => Effect.void);`,
      `${effectImport}\nexport const a = work.pipe(Effect.catchCause(_ => Effect.void));`,
      `${effectImport}\nexport const a = work.pipe(Effect.catchDefect(function () { return Effect.void; }));`,
      `${effectImport}\nexport const a = work.pipe(Effect.catchIf(isRetryable, () => Effect.void));`,
      `${effectImport}\nexport const a = work.pipe(Effect.onError(() => Effect.void));`,
      `${effectImport}\nexport const a = work.pipe(Effect.onExit((_exit) => Effect.void));`,
      `${effectImport}\nexport const a = work.pipe(Effect.tapError(() => Effect.void));`,
      `${effectImport}\nexport const a = work.pipe(Effect.tapCause(() => Effect.void));`,
      `${effectImport}\nexport const a = work.pipe(Effect.tapDefect(() => Effect.void));`,
      `${effectImport}\nexport const a = work.pipe(Effect.mapError(() => "failed"));`,
      `${effectImport}\nexport const a = work.pipe(Effect.mapBoth({ onSuccess: (v) => v, onFailure: () => "failed" }));`,
      `${effectImport}\nexport const a = work.pipe(Effect.match({ onSuccess: () => true, onFailure: () => false }));`,
      `${effectImport}\nexport const a = work.pipe(Effect.matchCause({ onSuccess: () => true, onFailure(_cause) { return false; } }));`,
      `${aliasedEffectImport}\nexport const a = work.pipe(Fx.catch(() => Effect.void));`,
      'import { Effect as Fx } from "effect";\nexport const a = work.pipe(Fx.catch(() => Fx.void));',
      `${effectImport}\nexport const a = work.pipe(Effect.catch((_err: Error) => Effect.void));`,
      `${effectImport}\nexport const a = work.pipe(Effect.catch((..._args: unknown[]) => Effect.void));`,
      `${effectImport}\nexport const a = Effect.catchIf(work, isRetryable, () => Effect.void);`,
      'import * as Layer from "effect/Layer";\nexport const a = layer.pipe(Layer.catch(() => fallback));',
      'import * as Stream from "effect/Stream";\nexport const a = stream.pipe(Stream.catchCause(() => Stream.empty));',
    ],
    (source, index) => ({
      file: `apps/server/src/dropped-error-invalid-${index}.ts`,
      source,
      rules: ["no-dropped-error-argument"],
    }),
  ),
  {
    file: "apps/server/src/dropped-error-valid.ts",
    source: `${effectImport}
export const a = work.pipe(
  Effect.catch((error) => Effect.logError("failed", error)),
  Effect.onError((cause) => Effect.logError("failed", cause)),
  Effect.tapError((error) => Effect.logWarning("warn", error)),
  Effect.mapError((cause) => wrap(cause)),
  Effect.catchTag("NotFound", () => Effect.void),
  Effect.catchTags({ NotFound: () => Effect.void }),
  Effect.match({ onSuccess: () => true, onFailure: (error) => report(error) }),
  Effect.orElseSucceed(() => null),
);`,
    rules: [],
  },
  {
    file: "apps/server/test/dropped-error-in-test.test.ts",
    source: `${effectImport}\nexport const a = work.pipe(Effect.catch(() => Effect.void));`,
    rules: [],
  },
  ...Arr.map(
    [
      "export const send = make();",
      "export let send = make();",
      "export var send = make();",
      "export { send };",
      "export { send as dispatch };",
      "export default send;",
      "function f() { return send; }",
      "const f = () => send;",
      "const f = () => ({ send });",
      "function f() { return [{ nested: send }]; }",
      "const s = send;",
      "let s = send;",
      "var s = send;",
      "s = send;",
      "obj.x = send;",
    ],
    (source, index) => ({
      file: `apps/web/src/send-invalid-${index}.ts`,
      source,
      rules: ["no-leaked-send"],
    }),
  ),
  {
    file: "apps/web/src/send-valid.ts",
    source: "const f = () => ({ send: send(msg), nested: [send(msg)] });",
    rules: [],
  },
  ...Arr.map(["apps/web/src/app/page.ts", "apps/web/src/main.tsx"], (file) => ({
    file,
    source:
      "import { createSend } from 'jsx'; export const render = () => { const send = createSend(owner); return send(msg); };",
    rules: [],
  })),
  {
    file: "apps/web/src/send-factory.ts",
    source: "import { createSend as make } from 'jsx'; make(owner); jsx.createSend(owner);",
    rules: ["no-create-send", "no-create-send"],
  },
  ...Arr.map(
    [
      "h.div",
      "_h.el('div')",
      "h.text('hello')",
      "h['p']",
      "UiMenu(_h)",
      "DashboardPage(h, model)",
      "Kit.Card(_h, props)",
      "Button(h, props)",
      "h[`div`]",
      "(h).div",
      "h!.div",
      "const { div } = h;",
      "const { 'div': renderDiv } = _h;",
      "const { [`el`]: element } = _h;",
      "({ div: renderDiv } = h);",
      "Kit . Card(h, props)",
      "Kit?.Card(h, props)",
      "Button((h), props)",
      "Kit.Card<Props>(h, props)",
      'Kit["Card"](h, props)',
      "Kit?.[`Card`](_h, props)",
    ],
    (source, index) => ({
      file: `apps/web/src/effect-ui-invalid-${index}.ts`,
      source,
      rules: ["no-non-jsx-effect-ui"],
    }),
  ),
  {
    file: "apps/web/src/effect-ui-helper.ts",
    source:
      "h.props; h.reads(); h.isRunning(); h.id(); h.lazy(); h.keepAlive(); h.slots; h.query(); h.report(); _h['props']; h.queries; _h.previous; h.patched; h['queries']; _h[`previous`]; h['patched']; const { queries, previous: prev, ['patched']: patch } = h; String(h); Number(_h); Boolean((h)); Object(h);",
    rules: [],
  },
  {
    file: "apps/web/test/effect-ui-helper.ts",
    source: "h.div(); UiMenu(h);",
    rules: [],
  },
  ...serverEntryCases,
  {
    file: "apps/web/src/entry.ts",
    source: `${runEffect}\nPromise.resolve(1);`,
    rules: ["no-bare-promises"],
  },
  {
    file: "packages/domain/src/apps/web/src/entry.ts",
    source: runEffect,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "packages/domain/src/apps/mobile/src/config/env.ts",
    source: "export const origin = process.env.EXPO_PUBLIC_ORIGIN;",
    rules: ["no-direct-process-env"],
  },
  {
    file: "apps/server/src/runner-import.ts",
    source: 'import { runSync as run, runPromiseExit } from "effect/Effect";',
    rules: ["no-direct-effect-runs", "no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/unrelated-import.ts",
    source: 'import { runSync } from "./process";',
    rules: [],
  },
  {
    file: "apps/server/src/runner-callback.ts",
    source: 'import { Schema, Effect as Fx } from "effect";\nFx.runCallback(work);',
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-destructure.ts",
    source: `${effectImport}\nconst { runSync } = Effect;\nrunSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-destructure-renamed.ts",
    source: `${effectImport}\nconst { runFork: start } = Effect;\nstart(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace.ts",
    source: 'import * as Lib from "effect";\nLib.Effect.runSync(work);',
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace-computed.ts",
    source: 'import * as Lib from "effect";\nLib [ "Effect" ] [ "runSync" ] (work);',
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace-binding.ts",
    source: `${rootEffectImport}\nconst { Effect } = Lib;\nEffect.runSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace-binding-alias.ts",
    source: `${rootEffectImport}\nconst { Effect: Fx } = Lib;\nFx.runSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace-binding-export.ts",
    source: `${rootEffectImport}\nexport const { ["Effect"]: Fx } = Lib;\nFx.runSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace-binding-valid.ts",
    source: `${rootEffectImport}\nconst { Effect } = Lib;\nEffect.succeed(1);`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-namespace-binding-local.ts",
    source: `${rootEffectImport}\nfunction run() { const { Effect: Fx } = Lib; return Fx.runSync(work); }`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace-binding-shadow.ts",
    source: `${rootEffectImport}\nconst { Effect: Fx } = Lib;\nfunction run(Fx: { runSync(): number }) { return Fx.runSync(); }`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-namespace-source-shadow.ts",
    source: `${rootEffectImport}\nfunction run(Lib: { Effect: { runSync(): number } }) { const { Effect } = Lib; return Effect.runSync(); }`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-nested-extraction.ts",
    source: `${rootEffectImport}\nconst { Effect: { runSync } } = Lib;\nrunSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-nested-assignment.ts",
    source: `${rootEffectImport}\nlet run;\n({ Effect: { runSync: run } } = Lib);\nrun(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-nested-computed-extraction.ts",
    source: `${rootEffectImport}\nconst { Effect: { succeed, ["runSync"]: run } } = Lib;`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-nested-computed-assignment.ts",
    source: `${rootEffectImport}\nlet run;\n({ Effect: { ["runSync"]: run } } = Lib);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-destructure-computed-assignment.ts",
    source: `${aliasedEffectImport}\nlet run;\n({ ["runSync"]: run } = Fx);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-destructure-dynamic-key.ts",
    source: `${aliasedEffectImport}\nconst runSync = "succeed";\nconst { [runSync]: make } = Fx;`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-destructure-assignment.ts",
    source: `${aliasedEffectImport}\nlet runSync;\n({ runSync } = Fx);\nrunSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace-assignment.ts",
    source: `${rootEffectImport}\nlet Effect;\n({ Effect } = Lib);\nEffect.runSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace-assignment-valid.ts",
    source: `${rootEffectImport}\nlet Fx;\n({ Effect: Fx } = Lib);\nFx.succeed(1);`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-namespace-assignment-alias.ts",
    source: `${rootEffectImport}\nlet Fx;\n({ Effect: Fx } = Lib);\nFx.runSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-namespace-assignment-local.ts",
    source: `${rootEffectImport}\nfunction run() { let Fx; ({ Effect: Fx } = Lib); return Fx.runSync(work); }`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-parenthesized.ts",
    source: `${aliasedEffectImport}\n(Fx).runSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-wrapped.ts",
    source: `${effectImport}\n((Effect satisfies typeof Effect)).runSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-wrapped-unrelated.ts",
    source: `${aliasedEffectImport}\n(makeMock(Fx)).runSync();`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-root-import.ts",
    source: 'import { Effect } from "effect";\nEffect.runFork(work);',
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-shadow.ts",
    source:
      'import * as Fx from "effect/Effect";\nexport const mapped = Fx.map(work, f);\nexport const f = (Fx: { runSync(): number }) => Fx.runSync();',
    rules: [],
  },
  {
    file: "apps/server/src/runner-same-name.ts",
    source:
      'import * as Fx from "effect/Effect";\nFx.runSync(work);\nexport const f = (Fx: { runSync(): number }) => Fx.runSync();',
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-block-shadow.ts",
    source: `${runEffect}\n{\nconst Effect = mock();\nEffect.runSync();\n}`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-constructor-shadow.ts",
    source: `${aliasedEffectImport}\nclass Demo { constructor(Fx: { runSync(): number }) { Fx.runSync(); } }`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-constructor-property-shadow.ts",
    source: `${aliasedEffectImport}\nclass Demo { constructor(private Fx: { runSync(): number }) { Fx.runSync(); } }`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-constructor-default-callback.ts",
    source: `${aliasedEffectImport}\ntype Options = { map?: (n: number) => number };\nclass Demo { constructor({ map = (Fx: number) => Fx }: Options = {}) { Fx.runSync(Fx.succeed(map(1))); } }`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-constructor-nested-binding.ts",
    source: `${aliasedEffectImport}\nclass Demo { constructor({ items: [Fx] }: { items: [{ runSync(): number }] }) { Fx.runSync(); } }`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-for-of-shadow.ts",
    source: `${aliasedEffectImport}\nfor (const Fx of items) { Fx.runSync(); }`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-for-of-default-callback.ts",
    source: `${aliasedEffectImport}\ntype Options = { map?: (n: number) => number };\nfunction each(options: Options[]) { for (const { map = (Fx: number) => Fx } of options) { Fx.runSync(Fx.succeed(map(1))); } }`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-for-of-computed-callback.ts",
    source: `${aliasedEffectImport}\nconst key = (map: (key: "item") => "item") => map("item");\nfunction each(items: { item: number }[]) { for (const { [key((Fx) => Fx)]: item } of items) { Fx.runSync(Fx.succeed(item)); } }`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/server/src/runner-for-in-shadow.ts",
    source: `${aliasedEffectImport}\nfor (const Fx in items) { Fx.runSync(); }`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-for-shadow.ts",
    source: `${aliasedEffectImport}\nfor (let Fx = mock(); keepGoing(); step()) { Fx.runSync(); }`,
    rules: [],
  },
  {
    file: "apps/server/src/runner-unshadowed-import.ts",
    source: `${aliasedEffectImport}\nclass Demo { constructor(Fx: { runSync(): number }) { Fx.runSync(); } }\nfor (const Fx of items) { Fx.runSync(); }\nFx.runSync(work);`,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "apps/mobile/src/runtime/request-intent.ts",
    source: runEffect,
    rules: [],
  },
  {
    file: "apps/mobile/src/runtime/reusable.ts",
    source: runEffect,
    rules: ["no-direct-effect-runs"],
  },
  {
    file: "packages/domain/src/mapped-unknown.ts",
    source: "export type Meta = { [K in string]: unknown };",
    rules: ["no-unsafe-dictionary-type"],
  },
  {
    file: "packages/domain/src/mapped-empty.ts",
    source: "export type Meta = { readonly [K in string]?: {} };",
    rules: ["no-unsafe-dictionary-type"],
  },
  {
    file: "packages/domain/src/mapped-value.ts",
    source: "export type Meta = { [K in string]: { count: number } };",
    rules: [],
  },
  {
    file: "apps/mobile/src/config/env.ts",
    source: "export const origin = process.env.EXPO_PUBLIC_ORIGIN;",
    rules: [],
  },
  {
    file: "apps/mobile/app/route.tsx",
    source: "export const route = () => { throw new Error('invalid'); };",
    rules: ["no-throw-in-effect-modules"],
  },
  {
    file: "packages/db/src/probe.ts",
    source: "export const run = () => { throw new Error('invalid'); };",
    rules: ["no-throw-in-effect-modules"],
  },
  {
    file: "packages/brand/src/mark.ts",
    source: "throw new TypeError();",
    rules: [],
  },
  {
    file: "packages/brand/src/new-module.ts",
    source: "throw new Error();",
    rules: ["no-throw-in-effect-modules"],
  },
  {
    file: "infra/alchemy/src/promise.ts",
    source: "globalThis.Promise.reject(error);",
    rules: ["no-bare-promises"],
  },
  {
    file: "packages/adapters/src/env.ts",
    source: "globalThis.process.env.NODE_ENV;",
    rules: ["no-direct-process-env"],
  },
  {
    file: "packages/adapters/src/recover.ts",
    source: "try { perform(); } catch { recover(); }",
    rules: ["no-try-catch"],
  },
  {
    file: "packages/core/src/typed-parameter.ts",
    source: "const run = (because: unknown) => because;",
    rules: ["no-unknown-parameters"],
  },
  {
    file: "packages/core/src/probe.test.ts",
    source: `${runEffect}\nPromise.resolve(1); throw new Error('fixture');`,
    rules: [],
  },
  {
    file: "apps/mobile/src/testing/probe.ts",
    source: `${runEffect}\nthrow new Error('fixture');`,
    rules: [],
  },
  {
    file: "apps/mobile/src/testing/router-stand-in.ts",
    source: 'import { mock } from "bun:test"; mock.module("expo-router", () => ({}));',
    rules: [],
  },
  {
    file: "apps/mobile/src/updates/custom-stand-in.ts",
    source: 'import { mock } from "bun:test"; mock.module("expo-updates", () => ({}));',
    rules: [],
  },
  {
    file: "apps/mobile/src/features/contacts/direct-mock.test.tsx",
    source: 'import { mock } from "bun:test"; mock["module"]("expo-router", () => ({}));',
    rules: ["no-mock-module-outside-testing"],
  },
  {
    file: "apps/mobile/src/local/kv-allowed.ts",
    source: 'import AsyncStorage from "@react-native-async-storage/async-storage";',
    rules: [],
  },
  {
    file: "apps/mobile/src/platform/kv-allowed.ts",
    source: 'import AsyncStorage from "@react-native-async-storage/async-storage";',
    rules: [],
  },
  {
    file: "apps/mobile/src/testing/kv-allowed.ts",
    source: 'import AsyncStorage from "@react-native-async-storage/async-storage";',
    rules: [],
  },
  {
    file: "apps/mobile/src/workspace/direct-storage-invalid.ts",
    source: 'const s = import("@react-native-async-storage/async-storage");',
    rules: ["no-direct-async-storage"],
  },
  {
    file: "packages/core/src/test/fixture.ts",
    source: `${runEffect}\nthrow new Error('fixture');`,
    rules: [],
  },
  {
    file: "packages/core/src/generated/probe.ts",
    source: `${runEffect}\nexport type Value = unknown;`,
    rules: [],
  },
  {
    file: "apps/web/src/cross-app-invalid.ts",
    source: 'import { x } from "@kvitbit/mobile";\nexport const y = () => x();',
    rules: ["design-system-one-way-imports"],
  },
  {
    file: "apps/server/src/cross-app-invalid.ts",
    source: 'import { x } from "@kvitbit/web";\nexport const y = () => x();',
    rules: ["design-system-one-way-imports"],
  },
  {
    file: "apps/mobile/src/cross-app-invalid.ts",
    source: 'import { x } from "@kvitbit/web";\nexport const y = () => x();',
    rules: ["mobile-design-system-one-way-imports"],
  },
  {
    file: "apps/mobile/src/features/upward-app-invalid.ts",
    source: 'import { x } from "../../app/sign-in";\nexport const y = () => x();',
    rules: ["mobile-design-system-one-way-imports"],
  },
  {
    file: "apps/mobile/src/ui/a/b/deep-upward-invalid.tsx",
    source: 'import { x } from "../../../features/auth";\nexport const y = () => x();',
    rules: ["mobile-design-system-one-way-imports"],
  },
  {
    file: "apps/mobile/src/ui/a/b/deep-internal-valid.tsx",
    source: 'import { x } from "../../tokens";\nexport const y = () => x();',
    rules: [],
  },
  {
    file: "apps/mobile/src/ui/a/b/c/very-deep-upward-invalid.tsx",
    source: 'import { x } from "../../../../features/auth";\nexport const y = () => x();',
    rules: ["mobile-design-system-one-way-imports"],
  },
  {
    file: "apps/mobile/src/features/lucide-barrel-invalid.tsx",
    source: 'import { Mail } from "lucide-react-native";\nexport const View = () => <Mail />;',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/mobile/src/features/lucide-icons-barrel-invalid.tsx",
    source:
      'import { Mail } from "lucide-react-native/icons";\nexport const View = () => <Mail />;',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/mobile/src/features/lucide-subpath-valid.tsx",
    source:
      'import Mail from "lucide-react-native/icons/mail";\nexport const View = () => <Mail />;',
    rules: [],
  },
  {
    file: "apps/mobile/src/features/rn-text-invalid.tsx",
    source: 'import { Text } from "react-native";\nexport const View = () => <Text>Hi</Text>;',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/mobile/benchmark/rn-text-invalid.tsx",
    source: 'import { Text } from "react-native";\nexport const View = () => <Text>Hi</Text>;',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/mobile/src/ui/rn-text-valid.tsx",
    source: 'import { Text, TextInput } from "react-native";\nexport const x = [Text, TextInput];',
    rules: [],
  },
  {
    file: "apps/web/src/page/public/raw-variant-container-invalid.tsx",
    source: 'export const View = () => <div class="@[560px]:grid-cols-2" />;',
    rules: ["design-system-no-raw-values"],
  },
  {
    file: "apps/web/src/page/public/raw-variant-rem-invalid.tsx",
    source: 'export const View = () => <div class="@max-[40rem]:hidden" />;',
    rules: ["design-system-no-raw-values"],
  },
  {
    file: "apps/web/src/page/public/raw-variant-breakpoint-invalid.tsx",
    source: 'export const View = () => <div class="data-[above-nav=true]:max-[901px]:bottom-4" />;',
    rules: ["design-system-no-raw-values"],
  },
  {
    file: "apps/web/src/page/public/raw-variant-media-invalid.tsx",
    source: 'export const View = () => <div class="[@media(min-width:901px)]:block" />;',
    rules: ["design-system-no-raw-values"],
  },
  {
    file: "apps/web/src/page/public/raw-variant-named-valid.tsx",
    source:
      'export const View = () => <div class="@3xl:px-7 md:grid-cols-2 data-[checked]:bg-primary w-[var(--kb-width)] [&:last-child>td]:border-b-0" />;',
    rules: [],
  },
  {
    file: "packages/core/src/export-type-star-invalid.ts",
    source: 'export type * from "./items";',
    rules: ["no-wildcard-reexport"],
  },
  {
    file: "packages/core/src/testing/export-star-invalid.ts",
    source: 'export * from "./ports";',
    rules: ["no-wildcard-reexport"],
  },
  {
    file: "packages/core/src/prefix-shape-invalid.ts",
    source: "export interface ShapeRecord { readonly id: string; }\nexport const shapeOf = 1;",
    rules: ["no-shape-in-symbol-names", "no-shape-in-symbol-names"],
  },
  {
    file: "formal/probe.replay.test.ts",
    source: `${runEffect}\nthrow new Error('fixture');`,
    rules: [],
  },
  {
    file: "infra/alchemy/src/release/stdio-write-invalid.ts",
    source:
      'export const emit = () => { process.stdout.write("a"); process.stderr.write("b"); process["stderr"]["write"]("c"); };',
    rules: [
      "no-direct-bun-spawn-or-stdio",
      "no-direct-bun-spawn-or-stdio",
      "no-direct-bun-spawn-or-stdio",
    ],
  },
  {
    file: "infra/alchemy/src/release/bun-spawn-computed-invalid.ts",
    source: 'import { spawn } from "bun"; export const run = () => [Bun["spawn"](["git"]), spawn];',
    rules: ["no-direct-bun-spawn-or-stdio", "no-direct-bun-spawn-or-stdio"],
  },
  {
    file: "infra/alchemy/src/release/bun-helpers-valid.ts",
    source:
      'export const digest = (raw: string) => new Bun.CryptoHasher("sha256").update(Bun.stripANSI(raw)).digest("hex");',
    rules: [],
  },
  {
    file: "infra/alchemy/src/release/globals-invalid.ts",
    source: 'export const load = () => [fetch("https://example.test"), globalThis];',
    rules: ["noRestrictedGlobals", "noRestrictedGlobals"],
  },
  {
    file: "infra/alchemy/test/release-globals-invalid.test.ts",
    source: 'export const spy = () => [fetch("https://example.test"), globalThis];',
    rules: ["noRestrictedGlobals", "noRestrictedGlobals"],
  },
  {
    file: "infra/alchemy/test/cloudflare-edge-valid.test.ts",
    source: 'export const worker = () => [fetch("https://example.test"), globalThis];',
    rules: [],
  },
  {
    file: "infra/alchemy/src/other-spawn-valid.ts",
    source: 'export const run = () => { Bun.spawn(["git"]); process.stderr.write("ok"); };',
    rules: [],
  },
  {
    file: "apps/server/src/aead-string-invalid.ts",
    source: 'export const a = "aes-256-gcm"; export const b = `AES-128-GCM`;',
    rules: ["no-raw-aead", "no-raw-aead"],
  },
  {
    file: "apps/server/src/aead-node-invalid.ts",
    source:
      'import { createCipheriv as enc } from "node:crypto"; import * as c from "node:crypto"; c.createDecipheriv; c["createCipheriv"];',
    rules: ["no-raw-aead", "no-raw-aead", "no-raw-aead"],
  },
  {
    file: "packages/adapters/src/crypto/aead-allowed.ts",
    source: 'import { createCipheriv } from "node:crypto"; export const alg = "AES-GCM";',
    rules: [],
  },
  {
    file: "packages/adapters/src/push/webpush.ts",
    source: 'export const alg = "AES-GCM";',
    rules: [],
  },
  {
    file: "infra/alchemy/src/state-encryption.ts",
    source: 'import { createCipheriv } from "node:crypto"; export const alg = "aes-256-gcm";',
    rules: [],
  },
  {
    file: "apps/server/src/ip-policy-named-invalid.ts",
    source: 'import { isIPv4 as checkV4, isIPv6 } from "node:net";',
    rules: ["no-ip-range-policy", "no-ip-range-policy"],
  },
  {
    file: "apps/server/src/ip-policy-namespace-invalid.ts",
    source: 'import * as net from "node:net"; net.isIPv4("1.1.1.1"); net["isIPv6"]("::1");',
    rules: ["no-ip-range-policy", "no-ip-range-policy"],
  },
  {
    file: "apps/server/src/ip-policy-default-invalid.ts",
    source: 'import net from "node:net"; new net.BlockList(); const { isIPv6 } = net;',
    rules: ["no-ip-range-policy", "no-ip-range-policy"],
  },
  {
    file: "apps/server/src/ip-policy-isip-valid.ts",
    source:
      'import { isIP } from "node:net"; import * as net from "node:net"; isIP("1.1.1.1"); net.isIP("::1");',
    rules: [],
  },
  {
    file: "packages/adapters/src/egress/address.ts",
    source: 'import { BlockList, isIPv4, isIPv6 } from "node:net";',
    rules: [],
  },
  {
    file: "apps/server/src/http/mobile/storage.ts",
    source: 'import * as Transport from "effect/http/HttpClient";',
    rules: ["no-manual-provider-http"],
  },
  {
    file: "apps/server/src/wiring/attachmentInventory.ts",
    source: 'import * as Transport from "effect/http/HttpClient";',
    rules: ["no-manual-provider-http"],
  },
];

// ADR-0014 guarding layer 3: the transport allowlist in biome.jsonc.
const localFirstGuardCases = [
  {
    file: "apps/web/src/page/transport-import-invalid.ts",
    source: 'export { KvitbitApi } from "@kvitbit/ui-port/api/transport";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/page/core-runtime-import-invalid.ts",
    source: 'export { deliveryJob } from "@kvitbit/core/runtime";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/ui/http-import-invalid.ts",
    source: 'export { layer } from "effect/http/FetchHttpClient";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/webmcp/http-api-import-invalid.ts",
    source: 'export { make } from "effect/http-api/HttpApiClient";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/page/idb-import-invalid.ts",
    source: 'export { open } from "../local/idb/database";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/page/local-root-import-invalid.ts",
    source: 'export { LocalLive } from "../local";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/page/local-coordination-import-invalid.ts",
    source: 'export { lockName } from "../local/coordination";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/webmcp/local-nested-import-invalid.ts",
    source: 'export { keyValue } from "../../local/key-value";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/ui/local-dot-import-invalid.ts",
    source: 'export { remote } from "./local/remote";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/app/local-import-invalid.ts",
    source: 'export { remote } from "../local/remote";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/page/local-prefix-valid.ts",
    source: 'export { notes } from "../localization";',
    rules: [],
  },
  {
    file: "apps/web/src/page/ui-port-local-valid.ts",
    source:
      'export { KeyValue, LocalClock, LocalRemote } from "@kvitbit/ui-port/local";\nexport { memory } from "@kvitbit/ui-port/local/memory";',
    rules: [],
  },
  {
    file: "apps/web/src/local/index-local-valid.ts",
    source: 'export { LocalLive } from "../local/idb/persistence";',
    rules: [],
  },
  {
    file: "apps/web/src/page/shell-commands-import-invalid.ts",
    source: 'export { RunShell } from "../../app/shell-commands";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/app/shell-commands-import-valid.ts",
    source: 'export { RunShell } from "./shell-commands";',
    rules: [],
  },
  {
    file: "apps/web/src/local/transport-import-valid.ts",
    source:
      'export { KvitbitApi } from "@kvitbit/ui-port/api/transport";\nexport { layer } from "effect/http/FetchHttpClient";',
    rules: [],
  },
  {
    file: "apps/web/src/local/rpc-import-invalid.ts",
    source: 'export { make } from "effect/rpc/RpcClient";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "apps/web/src/local/core-runtime-import-invalid.ts",
    source: 'export { deliveryJob } from "@kvitbit/core/runtime";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "packages/ui-port/src/api/socket-import-invalid.ts",
    source: 'export { makeWebSocket } from "effect/socket";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "packages/ui-port/src/local/transport-relative-invalid.ts",
    source: 'export { layer } from "../api/transport";',
    rules: ["noRestrictedImports"],
  },
  {
    file: "packages/ui-port/src/local/http-api-type-valid.ts",
    source:
      'import type * as HttpApiClient from "effect/http-api/HttpApiClient";\nexport type Client = HttpApiClient.Client<never, never, never>;',
    rules: [],
  },
  {
    file: "apps/web/src/page/fetch-global-invalid.ts",
    source: 'export const load = () => fetch("/api");',
    rules: ["noRestrictedGlobals"],
  },
  {
    file: "apps/web/src/app/storage-global-invalid.ts",
    source: 'export const read = () => localStorage.getItem("key");',
    rules: ["noRestrictedGlobals"],
  },
  {
    file: "apps/web/src/page/shadowed-global-valid.ts",
    source: "export const call = (fetch: () => number) => fetch();",
    rules: [],
  },
  {
    file: "apps/web/src/local/fetch-global-valid.ts",
    source:
      'export const load = () => [fetch("/api"), window.fetch, globalThis.navigator.locks, indexedDB];',
    rules: [],
  },
  {
    file: "apps/web/src/entry-server.ts",
    source: 'export const load = () => globalThis.fetch("/api");',
    rules: [],
  },
  {
    file: "apps/web/src/ui/navigator-locks-invalid.ts",
    source: "export const locks = () => globalThis.navigator.locks;",
    rules: ["no-raw-transport"],
  },
  {
    file: "apps/web/src/ui/navigator-beacon-invalid.ts",
    source: 'export const beacon = () => navigator.sendBeacon("/api/v1/x", "");',
    rules: ["no-raw-transport"],
  },
  {
    file: "apps/web/src/ui/navigator-alias-invalid.ts",
    source: "const { storage } = navigator;\nexport const quota = () => storage;",
    rules: ["no-raw-transport"],
  },
  {
    file: "apps/web/src/ui/navigator-valid.ts",
    source: "export const language = () => navigator.language;",
    rules: [],
  },
  {
    file: "packages/ui-port/src/local/raw-transport-invalid.ts",
    source: "export const database = () => self.indexedDB;",
    rules: ["no-raw-transport"],
  },
  {
    file: "apps/web/src/webmcp/lookup-yield-invalid.ts",
    source: `${effectImport}\nexport const client = Effect.gen(function* () {\n  return yield* Api.KvitbitApi;\n});`,
    rules: ["no-transport-lookup"],
  },
  {
    file: "apps/web/src/page/lookup-import-invalid.ts",
    source:
      'import { context } from "effect/Effect";\nexport const services = context<HttpClient.HttpClient>();',
    rules: ["no-transport-lookup"],
  },
  {
    file: "apps/web/src/ui/raw-transport-branches-invalid.ts",
    source: Arr.join(
      [
        "export const chained = window.window.fetch;",
        "export const keyed = globalThis[`indexedDB`];",
        "const picked = ready ? window : fallback;",
        "export const defaulted = (scope = globalThis) => scope;",
        "const { ...everything } = self;",
        "let assigned;",
        "assigned = navigator;",
        "export { picked, everything, assigned };",
      ],
      "\n",
    ),
    rules: Arr.replicate("no-raw-transport", 6),
  },
  {
    file: "apps/web/src/ui/raw-transport-branches-valid.ts",
    source:
      "const { clipboard: storage } = navigator;\nexport const top = (window = { fetch: 1 }) => window.fetch;\nexport { storage };",
    rules: [],
  },
  {
    file: "apps/web/src/ui/raw-transport-jsx-invalid.tsx",
    source:
      'export const view = () => <img alt="" src={window.localStorage.getItem("k") ?? ""} />;',
    rules: ["no-raw-transport"],
  },
  {
    file: "apps/web/src/app/lookup-branches-invalid.ts",
    source: Arr.join(
      [
        'import * as Ctx from "effect/Context";',
        effectImport,
        "export const read = (ctx: Context) => Ctx.get(ctx, Api.KvitbitApi);",
        "export const wrapped = Effect.gen(function* () {",
        "  return yield* (Ports.LocalRemote as never);",
        "});",
        "export const option = Effect.serviceOption(LocalPersistence);",
      ],
      "\n",
    ),
    rules: Arr.replicate("no-transport-lookup", 3),
  },
  {
    file: "apps/web/src/page/key-value-lookup-invalid.ts",
    source: `${effectImport}\nexport const store = Effect.gen(function* () {\n  return yield* KeyValue;\n});`,
    rules: ["no-transport-lookup"],
  },
  {
    file: "apps/web/src/ui/local-clock-lookup-invalid.ts",
    source: `${effectImport}\nexport const clock = Effect.serviceOption(LocalClock);`,
    rules: ["no-transport-lookup"],
  },
  {
    file: "apps/web/src/app/session-lookup-valid.ts",
    source: `${effectImport}\nexport const session = Effect.serviceOption(LocalSession);`,
    rules: [],
  },
  {
    file: "packages/ui-port/src/local/port-lookup-valid.ts",
    source: `${effectImport}\nexport const remote = Effect.gen(function* () {\n  return yield* LocalRemote;\n});`,
    rules: [],
  },
  {
    file: "packages/ui-port/src/local/key-value-lookup-valid.ts",
    source: `${effectImport}\nexport const store = Effect.gen(function* () {\n  return yield* KeyValue;\n});`,
    rules: [],
  },
  {
    file: "apps/web/src/local/lookup-valid.ts",
    source: `${effectImport}\nexport const client = Effect.serviceOption(Api.KvitbitApi);`,
    rules: [],
  },
];

const report = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      diagnostics: Schema.Array(
        Schema.Struct({
          category: Schema.String,
          message: Schema.String,
          severity: Schema.String,
          location: Schema.Struct({ path: Schema.String }),
        }),
      ),
    }),
  ),
);
const ruleLabel = /^\[(?:anti-slop\/)?([\w-]+)\]/;

test("Biome enforces every GritQL rule and keeps its configured path boundaries", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = yield* path.fromFileUrl(new URL("..", import.meta.url));
    const scratch = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-lint-rules-" });
    const lintFiles = yield* fs.readDirectory(path.join(root, "lint"));
    const plugins = Arr.filter(lintFiles, Str.endsWith(".grit"));
    expect(Arr.sort(plugins, Order.String)).toEqual(
      Arr.sort(
        Arr.map(ruleCases, ({ rule }) => `${rule}.grit`),
        Order.String,
      ),
    );

    for (const config of ["biome.jsonc", "packages/db/biome.json"]) {
      const target = path.join(scratch, config);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.copyFile(path.join(root, config), target);
    }
    yield* fs.makeDirectory(path.join(scratch, "lint"));
    for (const plugin of plugins) {
      yield* fs.copyFile(path.join(root, "lint", plugin), path.join(scratch, "lint", plugin));
    }

    const cases = [
      ...scopeCases,
      {
        file: "packages/adapters/src/fx/raw-effect.ts",
        source:
          'import * as Transport from "effect/http/FetchHttpClient"; const send = Transport.Fetch;',
        rules: ["no-manual-provider-http"],
      },
      {
        file: "packages/adapters/src/fx/raw-named.ts",
        source: 'import { Fetch as send } from "effect/http/FetchHttpClient";',
        rules: ["no-manual-provider-http"],
      },
      {
        file: "packages/adapters/src/fx/effect-layer.ts",
        source:
          'import * as Transport from "effect/http/FetchHttpClient"; const live = Transport.layer;',
        rules: [],
      },
      {
        file: "packages/adapters/src/carddav/egress.ts",
        source: "const send = FetchHttpClient.Fetch;",
        rules: [],
      },
      {
        file: "apps/server/src/http/node-https.ts",
        source: 'const transport = import("node:https");',
        rules: ["no-manual-provider-http"],
      },
      {
        file: "apps/server/src/http/require-http.ts",
        source: 'const transport = require("node:http");',
        rules: ["no-manual-provider-http"],
      },
      {
        file: "apps/server/src/http/destructured.ts",
        source: "const { fetch: send } = globalThis;",
        rules: ["no-manual-provider-http"],
      },
      {
        file: "apps/server/src/http/assigned.ts",
        source: "({ fetch: send } = globalThis);",
        rules: ["no-manual-provider-http"],
      },
      {
        file: "apps/server/src/http/raw-computed.ts",
        source: 'const send = Transport["Fetch"];',
        rules: ["no-manual-provider-http"],
      },
      {
        file: "apps/server/src/http/manual-node.ts",
        source: 'import { request as send } from "node:https";',
        rules: ["no-manual-provider-http"],
      },
      {
        file: "apps/server/src/http/manual-dynamic.ts",
        source: 'const raw = import("effect/http/HttpClientRequest");',
        rules: ["no-manual-provider-http"],
      },
      {
        file: "packages/adapters/src/alias-fetch.ts",
        source: 'const send = globalThis["fetch"];',
        rules: ["no-manual-provider-http"],
      },
      {
        file: "packages/adapters/src/fx/generated-call.ts",
        source: 'client["/exrates"].dailyUsingGET1({query:{date}});',
        rules: [],
      },
      {
        file: "apps/server/src/manual-fetch.ts",
        source: "globalThis.fetch(url);",
        rules: ["no-manual-provider-http"],
      },
      {
        file: "packages/adapters/src/fx/manual-fetch.ts",
        source: "fetch(url);",
        rules: ["no-manual-provider-http"],
      },
      {
        file: "packages/adapters/src/fx/generated/client.ts",
        source: 'import * as HttpClientRequest from "effect/http/HttpClientRequest";',
        rules: [],
      },
      {
        file: "packages/adapters/src/fx/manual-request.ts",
        source: 'client.get("https://api.cnb.cz/cnbapi/exrates/daily", {urlParams: {date}});',
        rules: ["no-manual-provider-http"],
      },
      {
        file: "apps/server/src/http/runtime-import-invalid.ts",
        source: 'export { deliveryJob } from "@kvitbit/core/runtime";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/server/src/http/runtime-deep-import-invalid.ts",
        source:
          'export { dispatch } from "../../../../packages/core/src/modules/documents/deliveries/steps";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/server/src/http/export-worker-import-invalid.ts",
        source:
          'export { ExportJobs } from "../../../../packages/core/src/modules/reports/exports";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/server/src/http/webhook-worker-import-invalid.ts",
        source:
          'export { webhookTargets } from "../../../../packages/core/src/modules/notifications/webhook-steps";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/server/src/runtime/runtime-import-valid.ts",
        source: 'export { deliveryJob } from "@kvitbit/core/runtime";',
        rules: [],
      },
      ...localFirstGuardCases,
      {
        file: "apps/mobile/src/features/testing-import-invalid.ts",
        source: 'export { clock } from "@kvitbit/ui-port/testing";',
        rules: ["no-ui-port-testing-in-prod"],
      },
      {
        file: "apps/mobile/src/features/testing-import.test.ts",
        source: 'export { clock } from "@kvitbit/ui-port/testing";',
        rules: [],
      },
      {
        file: "packages/ui-port/src/testing/reexport-valid.ts",
        source: 'export { clock } from "@kvitbit/ui-port/testing";',
        rules: [],
      },
      {
        file: "apps/web/src/app/global-nav-invalid.ts",
        source: "export const ua = () => globalThis.navigator?.userAgent;",
        rules: ["no-app-browser-globals"],
      },
      {
        file: "apps/web/src/app/browser.ts",
        source: "export const ua = () => navigator.userAgent;",
        rules: [],
      },
      {
        file: "apps/web/src/app/webauthn.ts",
        source: "export const creds = () => globalThis.navigator?.credentials;",
        rules: [],
      },
      {
        file: "apps/web/src/page/local-adapters-invalid.ts",
        source: 'export { WEB_NAMESPACE } from "@kvitbit/local-adapters/browser";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/web/src/app/local-adapters-invalid.ts",
        source: 'export { LocalRemoteLive } from "@kvitbit/local-adapters/remote";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/web/src/local/local-adapters-valid.ts",
        source: 'export { WEB_NAMESPACE } from "@kvitbit/local-adapters/browser";',
        rules: [],
      },
      {
        file: "apps/mobile/src/features/local-adapters-invalid.ts",
        source: 'export { LocalRemoteLive } from "@kvitbit/local-adapters/remote";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/mobile/src/features/contacts/cross-feature-invalid.ts",
        source: 'export { parseDocumentSummary } from "../documents/codecs";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/mobile/src/features/contacts/cross-feature-reentry-invalid.ts",
        source: 'export { parseDocumentSummary } from "../../features/documents/codecs";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/mobile/src/features/contacts/sub/cross-feature-nested-invalid.ts",
        source: 'export { parseDocumentSummary } from "../../documents/codecs";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/mobile/src/features/contacts/sub/same-feature-parent-valid.ts",
        source:
          'export { helper } from "../sibling";\nexport { pragueTodayIsoDate } from "../../shared/dates";\nexport { Text } from "../../../ui";',
        rules: [],
      },
      {
        file: "apps/mobile/src/features/contacts/sub/shell-nested-invalid.ts",
        source: 'export { MoreScreen } from "../../../shell/more-screen";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/mobile/src/features/contacts/shell-import-invalid.ts",
        source: 'export { MoreScreen } from "../../shell/more-screen";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/mobile/src/features/contacts/shared-valid.ts",
        source:
          'export { pragueTodayIsoDate } from "../shared/dates";\nexport { Text } from "../../ui";',
        rules: [],
      },
      {
        file: "apps/mobile/src/shell/compose-valid.ts",
        source: 'export { SettingsMenuGroups } from "../features/settings/settings-menu";',
        rules: [],
      },
      {
        file: "apps/mobile/src/shell/local-adapters-invalid.ts",
        source: 'export { LocalRemoteLive } from "@kvitbit/local-adapters/remote";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/mobile/app/route-valid.tsx",
        source: 'export { DashboardScreen } from "../src/features/dashboard/dashboard-screen";',
        rules: [],
      },
      {
        file: "packages/ui-port/src/local/local-adapters-invalid.ts",
        source: 'export { WEB_NAMESPACE } from "@kvitbit/local-adapters/browser";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "packages/core/src/compose/passthrough-as-effect-invalid.ts",
        source: "export const AliasLive = Layer.effect(Alias, Canonical.asEffect());",
        rules: ["no-passthrough-service-alias"],
      },
      {
        file: "packages/core/src/compose/passthrough-layer-effect-invalid.ts",
        source: "export const AliasLive = Layer.effect(Alias, Effect.service(Canonical));",
        rules: ["no-passthrough-service-alias"],
      },
      {
        file: "packages/core/src/compose/passthrough-curried-invalid.ts",
        source: "export const AliasLive = Layer.effect(Alias)(Effect.service(Canonical));",
        rules: ["no-passthrough-service-alias"],
      },
      {
        file: "packages/core/src/compose/passthrough-pipe-effect-invalid.ts",
        source: "export const AliasLive = Effect.service(Canonical).pipe(Layer.effect(Alias));",
        rules: ["no-passthrough-service-alias"],
      },
      {
        file: "packages/core/test/compose/passthrough-outside-src-valid.ts",
        source: "export const AliasLive = Canonical.pipe(Effect.service, Layer.effect(Alias));",
        rules: [],
      },
      {
        file: "apps/server/src/http/core-testing-import-invalid.ts",
        source: 'export { TestCore } from "@kvitbit/core/testing";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "apps/server/src/runtime/core-testing-import-invalid.ts",
        source: 'export { TestCore } from "@kvitbit/core/testing";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "packages/core/src/modules/workspaces/testing-import-invalid.ts",
        source: 'export { TestCore } from "../../testing";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "packages/core/src/testing/testing-import-valid.ts",
        source: 'export { TestCore } from "./TestCore";',
        rules: [],
      },
      {
        file: "packages/ui-port/src/commands/core-root-import-invalid.ts",
        source: 'export { userOperationPort } from "@kvitbit/core";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "packages/ui-port/src/commands/core-contract-import-valid.ts",
        source: 'export { userOperationPort } from "@kvitbit/core/contract";',
        rules: [],
      },
      {
        file: "packages/core/test/e2e/internal-src-import-invalid.ts",
        source: 'export { LineViewData } from "../../src/modules/documents/view";',
        rules: ["noRestrictedImports"],
      },
      {
        file: "packages/core/test/e2e/public-entry-import-valid.ts",
        source: 'export { LineViewData } from "@kvitbit/core";',
        rules: [],
      },
      // no-optional-service-lookup scope & allowlist
      {
        file: "apps/server/src/wiring/optional-service-pipe-invalid.ts",
        source: `${effectImport}\nexport const probe = BlobStorage.pipe(Effect.serviceOption);`,
        rules: ["no-optional-service-lookup"],
      },
      {
        file: "apps/server/src/wiring/context-get-invalid.ts",
        source:
          'import * as Context from "effect/Context";\nexport const probe = (ctx: Context.Context<never>) => Context.getOption(ctx, BlobStorage);',
        rules: ["no-optional-service-lookup"],
      },
      {
        file: "apps/server/src/http/optional-service-allowlist-valid.ts",
        source: `${effectImport}
import * as Context from "effect/Context";
export const a = Effect.serviceOption(InternalApiCaller);
export const b = Effect.serviceOption(RequestClaimCheck);
export const c = Effect.serviceOption(RuntimeEnv);
export const d = Effect.serviceOption(sql.transactionService);
export const e = (ctx: Context.Context<never>) => Context.getOrUndefined(ctx, HttpRouter.RouteContext);
export const f = (endpoint: { annotations: Context.Context<never> }) => Context.get(endpoint.annotations, Revisioned);`,
        rules: [],
      },
      {
        file: "packages/core/src/optional-service-out-of-scope-valid.ts",
        source: `${effectImport}\nexport const probe = Effect.serviceOption(BlobStorage);`,
        rules: [],
      },
      // no-hidden-metadata scope & cases
      {
        file: "packages/core/src/hidden-symbol-invalid.ts",
        source: 'export const tag = Symbol("secret");',
        rules: ["no-hidden-metadata"],
      },
      {
        file: "apps/server/src/hidden-define-property-invalid.ts",
        source:
          'export const hide = (obj: Record<string, string>) => Object.defineProperty(obj, "k", { value: "v", enumerable: false });',
        rules: ["no-hidden-metadata"],
      },
      {
        file: "apps/server/src/hidden-reflect-define-invalid.ts",
        source:
          'export const hide = (obj: Record<string, string>) => Reflect.defineProperty(obj, "k", { value: "v" });',
        rules: ["no-hidden-metadata"],
      },
      {
        file: "apps/server/src/hidden-define-properties-invalid.ts",
        source:
          'export const hide = (obj: Record<string, string>) => Object.defineProperties(obj, { k: { value: "v", enumerable: false } });',
        rules: ["no-hidden-metadata"],
      },
      {
        file: "packages/core/src/well-known-symbol-valid.ts",
        source: "export const iter = (obj: ReadonlyArray<string>) => Symbol.iterator in obj;",
        rules: [],
      },
      // no-wiring-config-read scope & cases
      {
        file: "apps/server/src/wiring/load-contract-invalid.ts",
        source:
          'import { loadKvitbitEnv } from "../config-contract";\nexport const env = () => loadKvitbitEnv;',
        rules: ["no-wiring-config-read"],
      },
      {
        file: "apps/server/src/wiring/config-import-invalid.ts",
        source: 'import * as Config from "effect/Config";\nexport const c = () => Config;',
        rules: ["no-wiring-config-read"],
      },
      {
        file: "apps/server/src/wiring/config.ts",
        source:
          'import * as Config from "effect/Config";\nimport { loadKvitbitEnv } from "../config-contract";\nexport const x = [Config.String("A"), loadKvitbitEnv];',
        rules: [],
      },
      // no-sql-in-handlers scope & cases
      {
        file: "apps/server/src/http/groups/cliAuth.ts",
        source:
          'import * as SqlClient from "effect/sql/SqlClient";\nexport const s = () => SqlClient;',
        rules: ["no-sql-in-handlers"],
      },
      {
        file: "apps/server/src/http/groups/oauthConsent.ts",
        source: "export const run = (sql: (s: TemplateStringsArray) => unknown) => sql`select 1`;",
        rules: ["no-sql-in-handlers"],
      },
      {
        file: "apps/server/src/http/groups/apiKeys.ts",
        source:
          'import * as SqlClient from "effect/sql/SqlClient";\nexport const s = () => SqlClient;',
        rules: ["no-sql-in-handlers"],
      },
      {
        file: "apps/server/src/http/groups/me.ts",
        source:
          'import * as SqlClient from "effect/sql/SqlClient";\nexport const s = () => SqlClient;',
        rules: ["no-sql-in-handlers"],
      },
      {
        file: "apps/server/src/http/groups/connectedApps.ts",
        source:
          'import * as SqlClient from "effect/sql/SqlClient";\nexport const s = () => SqlClient;',
        rules: [],
      },
      {
        file: "apps/server/src/auth/cliAuthService.ts",
        source:
          'import * as SqlClient from "effect/sql/SqlClient";\nexport const s = () => SqlClient;',
        rules: [],
      },
      // no-scripts-relative-workspace-imports scope & cases
      {
        file: "scripts/release/escape-apps-invalid.ts",
        source: 'import { app } from "../../apps/server/src/app";\nexport const run = () => app;',
        rules: ["no-scripts-relative-workspace-imports"],
      },
      {
        file: "scripts/escape-infra-dynamic-invalid.ts",
        source: 'export const load = () => import("../infra/alchemy/src/config");',
        rules: ["no-scripts-relative-workspace-imports"],
      },
      {
        file: "scripts/escape-packages-export-invalid.ts",
        source: 'export { x } from "../packages/domain/src/index";',
        rules: ["no-scripts-relative-workspace-imports"],
      },
      {
        file: "scripts/system-notice.ts",
        source:
          'import { PgWorkerDatabaseLive } from "../apps/server/src/persistence/database";\nexport const db = () => PgWorkerDatabaseLive;',
        rules: [],
      },
      {
        file: "scripts/non-import-path-valid.ts",
        source: 'export const mobileDir = "../../apps/mobile";',
        rules: [],
      },
      {
        file: "formal/scripts-escape-out-of-scope-valid.ts",
        source: 'import { x } from "../packages/core/src/index";\nexport const run = () => x;',
        rules: [],
      },
    ];
    for (const {
      rule,
      invalid,
      valid,
      directory = "packages/core/src",
      extension = "ts",
      additionalRules = [],
    } of ruleCases) {
      cases.push(
        {
          file: `${directory}/${rule}-invalid.${extension}`,
          source: invalid,
          rules: [rule, ...additionalRules],
        },
        { file: `${directory}/${rule}-valid.${extension}`, source: valid, rules: [] },
      );
    }
    for (const { file, source } of cases) {
      const target = path.join(scratch, file);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, `${source}\n`);
    }

    const handle = yield* spawner.spawn(
      ChildProcess.make(
        path.join(root, "node_modules/.bin/biome"),
        [
          "lint",
          "--only=plugin",
          "--only=style/noRestrictedImports",
          "--only=style/noRestrictedGlobals",
          "--reporter=json",
          "--max-diagnostics=none",
          "--vcs-enabled=false",
          ...Arr.map(cases, ({ file }) => file),
        ],
        { cwd: scratch },
      ),
    );
    const { stdout, stderr, exitCode } = yield* Effect.all(
      {
        stdout: handle.stdout.pipe(Stream.decodeText, Stream.mkString),
        stderr: handle.stderr.pipe(Stream.decodeText, Stream.mkString),
        exitCode: handle.exitCode,
      },
      { concurrency: "unbounded" },
    );
    expect(stdout, stderr).not.toBe("");
    expect(Number(exitCode)).toBe(1);
    const { diagnostics } = yield* report(stdout);
    // The preset's own noRestrictedGlobals defaults (`error`, `event`) warn elsewhere in the repo.
    const guarded = Arr.filter(
      diagnostics,
      ({ category, severity }) =>
        category !== "lint/style/noRestrictedGlobals" || severity === "error",
    );
    const actual = Arr.map(guarded, ({ category, severity, message, location }) => {
      expect(severity).toBe("error");
      if (Str.startsWith("lint/style/noRestricted")(category)) {
        return `${location.path} ${Str.slice("lint/style/".length)(category)}`;
      }
      expect(category).toBe("plugin");
      const rule = ruleLabel.exec(message)?.[1];
      expect(rule, message).toBeDefined();
      return `${location.path} ${rule}`;
    });
    const expected = Arr.flatMap(cases, ({ file, rules }) =>
      Arr.map(rules, (rule) => `${file} ${rule}`),
    );
    expect(Arr.sort(actual, Order.String)).toEqual(Arr.sort(expected, Order.String));
  }).pipe(Effect.scoped, Effect.provide(BunServices.layer), Effect.runPromise));
