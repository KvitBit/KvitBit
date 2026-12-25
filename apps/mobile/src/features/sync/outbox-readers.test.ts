import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";
import * as Str from "effect/String";

// ADR-0018: raw `store.outbox` reads belong to the sync surface, the shared overlay hook and the
// inbox's monotone read state. Screens use the overlay hook or `SyncStatus` instead.
const ALLOWED = [
  "src/features/shared/use-pending-records.ts",
  "src/features/notifications/use-inbox.ts",
];
const isAllowed = (path: string) =>
  Arr.contains(ALLOWED, path) || Str.startsWith("src/features/sync/")(path);
const isTestSupport = (path: string) =>
  Str.includes(".test.")(path) ||
  Str.includes(".test-")(path) ||
  Str.startsWith("src/testing/")(path);
const OUTBOX_READ = /\.outbox\(/;

test("only the sync surface, the overlay hook and the inbox read the raw outbox", async () => {
  const root = `${import.meta.dir}/../../..`;
  const paths = await Array.fromAsync(new Bun.Glob("{src,app}/**/*.{ts,tsx}").scan({ cwd: root }));
  const sources = Arr.filter(paths, (path) => !isTestSupport(path));
  const contents = await Promise.all(
    Arr.map(sources, async (path) => ({ path, text: await Bun.file(`${root}/${path}`).text() })),
  );
  const readers = Arr.filterMap(contents, ({ path, text }) =>
    OUTBOX_READ.test(text) ? Result.succeed(path) : Result.failVoid,
  );
  expect(readers.length).toBeGreaterThan(0);
  expect(Arr.filter(readers, (path) => !isAllowed(path))).toEqual([]);
});
