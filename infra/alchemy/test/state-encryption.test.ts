import { expect, test } from "bun:test";
import { InMemoryService } from "alchemy/State/InMemoryState";
import type { PersistedState } from "alchemy/State/State";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { encryptStateStore, makeStateCipher } from "../src/state-encryption";

const address = { stack: "Kvitbit", stage: "prod", fqn: "Task" };
const passphrase = Redacted.make("test-state-passphrase");
const sealedPrefix = /^kvitbit:sealed:1:/;
const record = {
  kind: "action",
  status: "running",
  actionType: "Example",
  namespace: undefined,
  logicalId: "Task",
  fqn: "Task",
  downstream: [],
  inputHash: "fixture",
  input: {
    token: Redacted.make("sample-secret"),
    at: DateTime.toDateUtc(DateTime.makeUnsafe("2026-01-01")),
  },
} satisfies PersistedState;

test("state records and outputs round-trip across clients without exposing secrets", async () => {
  const store = await Effect.runPromise(InMemoryService());
  const writer = encryptStateStore(makeStateCipher(passphrase))(store);
  const reader = encryptStateStore(makeStateCipher(passphrase))(store);
  expect(await Effect.runPromise(writer.set({ ...address, value: record }))).toBe(record);
  const scope = { stack: address.stack, stage: address.stage };
  await Effect.runPromise(writer.setOutput({ ...scope, value: record.input }));
  const stored = await Effect.runPromise(store.get(address));
  expect(stored?.kind === "action" && stored.input).toMatch(sealedPrefix);
  const rawOutput = await Effect.runPromise(store.getOutput(scope));
  expect(rawOutput).toMatch(sealedPrefix);
  expect(await Effect.runPromise(reader.get(address))).toEqual(record);
  expect(await Effect.runPromise(reader.getOutput(scope))).toEqual(record.input);

  await expect(encryptStateStore()(store).get(address).pipe(Effect.runPromise)).rejects.toThrow(
    "ALCHEMY_STATE_PASSPHRASE",
  );
  const wrongKey = encryptStateStore(makeStateCipher(Redacted.make("wrong-key")))(store);
  await expect(wrongKey.get(address).pipe(Effect.runPromise)).rejects.toThrow("Could not open");
  if (stored === undefined) throw new Error("Missing stored record");
  const moved = { ...address, fqn: "OtherTask" };
  await Effect.runPromise(store.set({ ...moved, value: stored }));
  await expect(reader.get(moved).pipe(Effect.runPromise)).rejects.toThrow("Could not open");
});

test("existing state remains readable", async () => {
  const store = await Effect.runPromise(InMemoryService());
  await Effect.runPromise(store.set({ ...address, value: record }));
  const reader = encryptStateStore(makeStateCipher(passphrase))(store);
  expect(await Effect.runPromise(reader.get(address))).toEqual(record);
});
