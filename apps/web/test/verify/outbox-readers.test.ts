/**
 * ADR-0018 static invariant: raw `LocalStore.outbox` rows reach the UI through two seams only, so
 * transport state cannot leak into ad-hoc banners, filtered lists or pop-in rows. Every other
 * module reads pending intents through `pendingIntents` (`app/pending.ts`) and its overlays.
 *
 * The scan is syntactic (TypeScript AST): any `.outbox` / `["outbox"]` access or `{ outbox }`
 * destructuring counts, whatever the receiver is called.
 */
import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import ts from "typescript";

const { relative, resolve } = Path.Path.pipe(Effect.provide(Path.layer), Effect.runSync);
const WEB_SRC = resolve(import.meta.dirname, "../../src");
const MOBILE_SRC = resolve(import.meta.dirname, "../../../mobile/src");
const MOBILE_APP = resolve(import.meta.dirname, "../../../mobile/app");

/** Direct outbox readers, relative to `apps/web/src`, and why each one needs raw rows. */
const WEB_OUTBOX_READERS: Readonly<Record<string, string>> = {
  // The shell sync surface: lists deferred and attention intents with Discard/Resolve.
  "app/sync.ts": "sync surface",
  // The shared pending reader every overlay, save guard and draft restore goes through.
  "app/pending.ts": "shared overlay reader",
};

/** Direct outbox readers in `apps/mobile/src` (excluding local adapters and tests). */
const MOBILE_OUTBOX_READERS: Readonly<Record<string, string>> = {
  "features/notifications/use-inbox.ts": "monotone inbox ack overlay",
  "features/shared/use-pending-records.ts": "shared overlay hook",
  "features/sync/use-sync-intents.ts": "sync surface",
};

const isOutboxName = (name: ts.Node): boolean =>
  (ts.isIdentifier(name) || ts.isStringLiteral(name)) && name.text === "outbox";

/** Lines of `source` that read a member named `outbox`. */
const outboxReads = (fileName: string, source: string): ReadonlyArray<number> => {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const lines: Array<number> = [];
  const hit = (node: ts.Node) =>
    lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1);
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "outbox") hit(node);
    if (ts.isElementAccessExpression(node) && isOutboxName(node.argumentExpression)) hit(node);
    if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      isOutboxName(node.propertyName ?? node.name)
    )
      hit(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
};

const scan = async (
  root: string,
  ignore: (rel: string) => boolean = () => false,
): Promise<ReadonlyArray<string>> => {
  const paths = Arr.filter(
    [...new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: root, absolute: true })],
    (path) => !ignore(relative(root, path)),
  );
  const reads = await Promise.all(
    Arr.map(paths, async (path) => ({
      path,
      lines: outboxReads(path, await Bun.file(path).text()),
    })),
  );
  return Arr.sort(
    Arr.map(
      Arr.filter(reads, (read) => read.lines.length > 0),
      (read) => relative(root, read.path),
    ),
    Order.String,
  );
};

describe("raw outbox readers (ADR-0018)", () => {
  test("the scanner sees calls, element access and destructuring", () => {
    const sample = [
      "store.outbox(scope);",
      'service["outbox"](scope);',
      "const { outbox } = store;",
      "const { outbox: rows } = store;",
      "const value = { outbox: 1 };",
      "type T = { outbox: number };",
    ];
    expect(outboxReads("sample.ts", Arr.join(sample, "\n"))).toEqual([1, 2, 3, 4]);
  });

  test("apps/web/src reads raw outbox rows only through the sync surface and pending reader", async () => {
    expect(await scan(WEB_SRC)).toEqual(Arr.sort(Rec.keys(WEB_OUTBOX_READERS), Order.String));
  });

  test("apps/mobile/{src,app} UI reads raw outbox rows only through the sync surface, overlay hook and inbox", async () => {
    const found = await scan(
      MOBILE_SRC,
      (rel) =>
        Str.startsWith("local/")(rel) ||
        Str.startsWith("testing/")(rel) ||
        Str.includes(".test.")(rel) ||
        Str.includes(".test-")(rel),
    );
    expect(found).toEqual(Arr.sort(Rec.keys(MOBILE_OUTBOX_READERS), Order.String));
    expect(await scan(MOBILE_APP)).toEqual([]);
  });
});
