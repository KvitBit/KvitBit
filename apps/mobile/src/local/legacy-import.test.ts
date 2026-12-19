import { expect, test } from "bun:test";
import {
  type CachedList,
  type CachedRecord,
  type Checkpoint,
  type Intent,
  type StorageError,
  type StorageScope,
  StorageUnavailable,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { discoverLegacy, type LegacySource } from "./legacy-import";

const workspace = { _tag: "Workspace", userId: "user", workspaceId: "ws" } as const;
const account = { _tag: "Account", userId: "user" } as const;
const base = "kvitbit-native:scope:user:ws";

const intent = (id: string, seq: number, scope: StorageScope = workspace): Intent => ({
  id,
  kind: "contacts.update",
  scope,
  aggregate: `contacts:${id}`,
  target: { _tag: "Server", id: `c-${id}` },
  requestKey: `rk-${id}`,
  expectedRevision: 3,
  base: { name: "Before" },
  payload: { name: "After" },
  attempts: 2,
  firstSentAt: 1_000 + seq,
  createdAt: 900 + seq,
  seq,
  state: { _tag: "Backoff", until: 5_000 },
});
const pendingCreate: Intent = {
  ...intent("create", 0),
  kind: "contacts.create",
  aggregate: "pending:create",
  target: null,
  expectedRevision: null,
  firstSentAt: null,
  attempts: 0,
  state: { _tag: "Unconfirmed" },
};
const confirmations = [{ intentId: "e1", collection: "expenses", id: "x1", revision: 4 }] as const;
const record: CachedRecord = {
  collection: "contacts",
  id: "c-1",
  revision: 3,
  body: { name: "Before" },
  stale: false,
  storedAt: 10,
};
const list: CachedList = {
  collection: "contacts",
  key: "all",
  tag: "t",
  body: { items: [{ id: "c-1" }] },
  ids: ["c-1"],
  storedAt: 11,
};
const checkpoint: Checkpoint = { cursor: "cur", tag: "ft", syncedAt: 12 };
const cache = {
  records: [record],
  lists: [list],
  lookups: [],
  progress: [],
  views: [],
  checkpoint,
};

const encodeJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const json = <A>(value: A) => Effect.runSync(encodeJson(value));

const memorySource = (entries: Record<string, string>, failing?: string) => {
  const store = new Map(Record.toEntries(entries));
  const fail = (key: string) =>
    key === failing
      ? Effect.fail<StorageError>(StorageUnavailable.make({ reason: "read failed" }))
      : Effect.void;
  const source: LegacySource = {
    keys: Effect.sync(() => [...store.keys()]),
    get: (key) => fail(key).pipe(Effect.as(store.get(key) ?? null)),
    remove: (key) =>
      Effect.sync(() => {
        store.delete(key);
      }),
  };
  return { source, store };
};

const discover = (entries: Record<string, string>, limit?: number) =>
  Effect.runPromise(
    discoverLegacy(
      memorySource(entries).source,
      limit === undefined ? {} : { maxValueLength: limit },
    ),
  );
const refusal = (entries: Record<string, string>, limit?: number) =>
  Effect.runPromise(
    discoverLegacy(
      memorySource(entries).source,
      limit === undefined ? {} : { maxValueLength: limit },
    ).pipe(Effect.flip, Effect.map(reasonOf)),
  );

const reasonOf = (error: StorageError) =>
  "reason" in error ? { _tag: error._tag, reason: error.reason } : { _tag: error._tag };

const unrelated = {
  "kvitbit-native:kv:local:theme": json("dark"),
  "kvitbit-native:receipts:r1": json({ blob: "x" }),
  "kvitbit-native:request-intent:abc": json({ id: "abc" }),
  "kvitbit-native:scopesBackup": json([base]),
  "other-app:scope:user:ws:outbox": json([]),
};

test("a registered scope imports outbox, clocks and cache exactly and skips unrelated keys", async () => {
  const rows = [pendingCreate, intent("1", 1)];
  const found = await discover({
    ...unrelated,
    "kvitbit-native:scopes": json([base]),
    [`${base}:outbox`]: json({ rows, confirmations }),
    [`${base}:lostAt`]: json(7_000),
    [`${base}:cache`]: json(cache),
  });
  expect(found.keys).toEqual([
    `${base}:cache`,
    `${base}:lostAt`,
    `${base}:outbox`,
    "kvitbit-native:scopes",
  ]);
  expect(found.scopes).toEqual([{ scope: workspace, rows, lostAt: Option.some(7_000), cache }]);
});

test("the array outbox form, a null loss clock and an account scope decode", async () => {
  const accountBase = "kvitbit-native:scope:user:account";
  const row = { ...intent("p", 0, account), kind: "account.updatePreferences" } as const;
  const found = await discover({
    [`${accountBase}:outbox`]: json([row]),
    [`${accountBase}:lostAt`]: json(null),
  });
  expect(found.scopes).toEqual([
    {
      scope: account,
      rows: [row],
      lostAt: Option.none(),
      cache: { records: [], lists: [], lookups: [], progress: [], views: [], checkpoint: null },
    },
  ]);
});

test("orphaned keys without a registry, and registry-only scopes, are both found", async () => {
  const other = "kvitbit-native:scope:user:ws2";
  const found = await discover({
    "kvitbit-native:scopes": json([other]),
    [`${base}:outbox`]: json([intent("1", 0)]),
  });
  expect(found.keys).toEqual([`${base}:outbox`, "kvitbit-native:scopes"]);
  expect(Arr.map(found.scopes, (s) => s.scope)).toEqual([
    workspace,
    { _tag: "Workspace", userId: "user", workspaceId: "ws2" },
  ]);
  expect(found.scopes[1]?.rows).toEqual([]);
});

test("malformed registry and missing enumerated values block cleanup", async () => {
  expect(await refusal({ "kvitbit-native:scopes": "{bad" })).toMatchObject({
    reason: "legacy registry is undecodable",
  });
  const { source } = memorySource({ [base + ":outbox"]: json([]) });
  const failure = await Effect.runPromise(
    discoverLegacy({ ...source, get: () => Effect.succeed(null) }).pipe(Effect.flip),
  );
  expect(failure._tag).toBe("StorageAborted");
});

test("empty storage is empty, not an error", async () => {
  expect(await discover(unrelated)).toEqual({ keys: [], scopes: [] });
});

test("colon-containing ids resolve through the scope the intents carry", async () => {
  const key = "kvitbit-native:scope:a:b:c:outbox";
  const userColon = { _tag: "Workspace", userId: "a:b", workspaceId: "c" } as const;
  const workspaceColon = { _tag: "Workspace", userId: "a", workspaceId: "b:c" } as const;
  const resolved = await Promise.all(
    Arr.map([userColon, workspaceColon], (scope) =>
      discover({ [key]: json([intent("1", 0, scope)]) }),
    ),
  );
  expect(Arr.map(resolved, (found) => Arr.map(found.scopes, (s) => s.scope))).toEqual([
    [userColon],
    [workspaceColon],
  ]);
  const ambiguous = await refusal({ [key]: json([]) });
  expect(ambiguous).toMatchObject({
    _tag: "StorageAborted",
    reason: "legacy scope key is ambiguous",
  });
  const quiet = await refusal({ "kvitbit-native:scopes": json(["kvitbit-native:scope:a:b:c"]) });
  expect(quiet).toMatchObject({ reason: "legacy scope key is ambiguous" });
});

test("intents that name another scope or several scopes are refused", async () => {
  const other = { _tag: "Workspace", userId: "user", workspaceId: "elsewhere" } as const;
  expect(await refusal({ [`${base}:outbox`]: json([intent("1", 0, other)]) })).toMatchObject({
    reason: "legacy outbox names another scope",
  });
  expect(
    await refusal({
      [`${base}:outbox`]: json([intent("1", 0), intent("2", 1, other)]),
    }),
  ).toMatchObject({ reason: "legacy outbox names several scopes" });
  const asWorkspace = { _tag: "Workspace", userId: "user", workspaceId: "account" } as const;
  expect(
    await refusal({
      "kvitbit-native:scope:user:account:outbox": json([intent("1", 0, asWorkspace)]),
    }),
  ).toMatchObject({ reason: "legacy outbox names another scope" });
  expect(await refusal({ "kvitbit-native:scope:user:outbox": json([]) })).toMatchObject({
    reason: "legacy scope key names no scope",
  });
});

test("corrupt, unknown, duplicated or oversized outboxes are refused without payload in the reason", async () => {
  const cases: ReadonlyArray<readonly [string, string, number?]> = [
    ["{oops", "legacy outbox is undecodable"],
    [json({ version: 2, rows: [], confirmations: [] }), "legacy outbox is undecodable"],
    [json([{ ...intent("1", 0), extra: true }]), "legacy outbox is undecodable"],
    [json([intent("1", 0), intent("1", 1)]), "legacy outbox repeats an intent id"],
    [json([intent("1", 0)]), "legacy outbox exceeds the size limit", 64],
  ];
  const errors = await Promise.all(
    Arr.map(cases, ([raw, , limit]) => refusal({ [`${base}:outbox`]: raw }, limit)),
  );
  expect(errors).toEqual(Arr.map(cases, ([, reason]) => ({ _tag: "StorageAborted", reason })));
});

test("a corrupt or oversized loss clock is refused", async () => {
  expect(await refusal({ [`${base}:lostAt`]: json("soon") })).toMatchObject({
    reason: "legacy lostAt is undecodable",
  });
  expect(await refusal({ [`${base}:lostAt`]: json(5) }, 0)).toMatchObject({
    reason: "legacy lostAt is undecodable",
  });
});

test("invalid confirmed data imports an empty cache without a checkpoint and keeps edits", async () => {
  const rows = [intent("1", 0)];
  const invalid = [
    "{broken",
    json({ ...cache, schema: 2 }),
    json({ ...cache, records: [{ ...record, revision: -1 }] }),
    json({ ...cache, checkpoint: { cursor: 4 } }),
  ];
  const imported = await Promise.all(
    Arr.map(invalid, (raw) => discover({ [`${base}:cache`]: raw, [`${base}:outbox`]: json(rows) })),
  );
  for (const found of imported) {
    expect(found.scopes).toEqual([
      {
        scope: workspace,
        rows,
        lostAt: Option.none(),
        cache: { records: [], lists: [], lookups: [], progress: [], views: [], checkpoint: null },
      },
    ]);
  }
  const oversized = await refusal(
    {
      [`${base}:cache`]: json({ ...cache, records: [{ ...record, body: Str.repeat(4_096)("x") }] }),
      [`${base}:outbox`]: json(rows),
    },
    json(rows).length,
  );
  expect(oversized).toMatchObject({ reason: "legacy cache exceeds the size limit" });
});

test("an unknown key under the scope prefix is refused", async () => {
  expect(await refusal({ [`${base}:meta`]: json({}) })).toMatchObject({
    reason: "legacy scope key has an unknown suffix",
  });
});

test("read errors surface instead of reading as empty", async () => {
  const { source } = memorySource({ [`${base}:outbox`]: json([]) }, `${base}:outbox`);
  const error = await Effect.runPromise(discoverLegacy(source).pipe(Effect.flip));
  expect(error._tag).toBe("StorageUnavailable");
});

test("discovery never removes or rewrites legacy data", async () => {
  const entries = { [`${base}:outbox`]: "{oops", [`${base}:cache`]: "{broken" };
  const { source, store } = memorySource(entries);
  await Effect.runPromise(discoverLegacy(source).pipe(Effect.flip));
  expect(Record.fromEntries(store)).toEqual(entries);
});
