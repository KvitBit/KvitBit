import { expect, test } from "bun:test";
import {
  type IdbEnvironment,
  PWA_NAMESPACE,
  persistenceLayer,
  WEB_NAMESPACE,
} from "@kvitbit/local-adapters/browser";
import { type Intent, LocalPersistence } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import { fakeIndexedDb, Rows, workspace } from "./fixtures";

const pwa = (environment?: IdbEnvironment) =>
  persistenceLayer({ namespace: PWA_NAMESPACE, environment });
const web = (environment?: IdbEnvironment) =>
  persistenceLayer({ namespace: WEB_NAMESPACE, environment });

test("web and PWA retain ordered pending record chains across reopen in separate databases", async () => {
  const { environment } = fakeIndexedDb();
  const saved: readonly Intent[] = [
    { ...Rows.intent("price", 1), kind: "priceList.create", payload: { name: "Consulting" } },
    {
      ...Rows.intent("edit", 2),
      kind: "priceList.update",
      aggregate: "pending:price",
      target: { _tag: "Pending", intentId: "price" },
      payload: { name: "Design" },
    },
    { ...Rows.intent("expense", 3), kind: "expenses.record", payload: { status: "incomplete" } },
    {
      ...Rows.intent("change", 4),
      kind: "expenses.edit",
      aggregate: "pending:expense",
      target: { _tag: "Pending", intentId: "expense" },
      payload: { note: "Receipt" },
    },
  ];
  const open = LocalPersistence.pipe(Effect.flatMap((p) => p.open(workspace)));
  const read = Effect.flatMap(open, (storage) => storage.readOutbox);
  const save = Effect.flatMap(open, (storage) => storage.updateOutbox(() => [saved, undefined]));
  const run = <A, E>(adapter: typeof web, effect: Effect.Effect<A, E, LocalPersistence>) =>
    Effect.runPromise(effect.pipe(Effect.provide(adapter(environment))));
  await run(web, save);
  expect(await run(pwa, read)).toEqual([]);
  await run(pwa, save);
  expect(await run(web, read)).toEqual(saved);
  expect(await run(pwa, read)).toEqual(saved);
  const proof = {
    intentId: "edit",
    collection: "priceListItems",
    id: "server",
    revision: 2,
  } as const;
  const settle = Effect.flatMap(open, (storage) =>
    storage.updateOutbox((rows) => [rows.slice(2), undefined, [proof]]),
  );
  const confirmations = Effect.flatMap(open, (storage) => storage.readConfirmations);
  await run(web, settle);
  expect(await run(pwa, confirmations)).toEqual([]);
  await run(pwa, settle);
  for (const adapter of [web, pwa]) {
    expect(await run(adapter, read)).toEqual(saved.slice(2));
    expect(await run(adapter, confirmations)).toEqual([proof]);
  }
});
