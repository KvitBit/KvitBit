import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { UiError } from "../../src/api/errors";
import {
  CachePlanner,
  KeyValue,
  LocalPersistence,
  type LocalPersistenceService,
  type LocalRemoteService,
  StorageQuota,
} from "../../src/local";
import type { Engine } from "../../src/local/engine/context";
import { LocalEngineTesting } from "../../src/local/engine/layer";
import { Tracking } from "../../src/local/engine/tracking";
import { Fake, setup, USER, WS } from "./support";

const zero = { amount: "0", currency: "CZK" };
const CONTACT_ID = "0193a000-0000-7000-8000-000000000099";
const expenseId = (page: number, n: number) =>
  `0193a000-0000-7000-8000-${Str.padStart(6, "0")(String(page))}${Str.padStart(6, "0")(String(n))}`;
const expenseSummary = (id: string) => ({
  id,
  revision: 1,
  status: "complete",
  supplierName: null,
  supplierDocumentNumber: null,
  variableSymbol: null,
  issuedOn: null,
  total: null,
  currency: null,
  category: null,
  tags: [],
  attachments: 0,
  settlement: "unpaid",
});
const expenseView = (id: string) => ({
  id,
  revision: 1,
  status: "complete",
  supplier: null,
  supplierDocumentNumber: null,
  variableSymbol: null,
  issuedOn: null,
  taxableSupplyOn: null,
  dueOn: null,
  currency: null,
  total: null,
  vat: null,
  totals: null,
  selfAssessed: [],
  fx: null,
  totalCzk: null,
  deductibility: "full",
  deductibleVat: null,
  deductibleVatCzk: null,
  category: null,
  tags: [],
  note: null,
  attachments: [],
  payment: { settlement: "unpaid", paid: null, payments: 0 },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});
const documentSummary = (id: string) => ({
  id,
  kind: "invoice",
  number: null,
  status: "draft",
  locked: false,
  settlement: "unpaid",
  overdue: false,
  revision: 1,
  contact: { id: CONTACT_ID, name: "Acme" },
  issuedOn: "2026-01-01",
  dueOn: "2026-01-14",
  total: zero,
});
const draft = (id: string) => ({
  id,
  kind: "invoice",
  number: null,
  status: "draft",
  locked: false,
  settlement: "unpaid",
  overdue: false,
  revision: 1,
  taxDocument: false,
  contact: {
    contactId: CONTACT_ID,
    name: "Acme",
    ico: null,
    dic: null,
    legalForm: null,
    address: { street: null, city: null, postalCode: null, country: "CZ" },
    billingEmails: [],
  },
  issuer: {
    workspaceId: WS,
    name: "Studio",
    ico: null,
    dic: null,
    address: { street: null, city: null, postalCode: null, country: "CZ" },
    registerEntry: null,
    email: null,
    phone: null,
    web: null,
    regime: "non_vat_payer",
    bankAccount: null,
  },
  dates: { issuedOn: "2026-01-01", taxableSupplyOn: null, dueOn: "2026-01-14" },
  paymentMethod: "bank_transfer",
  lines: [],
  totals: {
    buckets: [],
    net: zero,
    vat: zero,
    roundingAdjustment: zero,
    gross: zero,
    vatCzk: null,
  },
  fx: null,
  statutoryNotes: [],
  paymentQr: null,
  related: [],
  share: null,
  deliveries: [],
});
const documentId = (n: number) => `0193a000-0000-7000-8000-00000000010${n}`;

const waitFor = (session: ReturnType<typeof LocalEngineTesting.makeSession>, state: string) =>
  session.status.pipe(
    Stream.filter((status) => status.backfill === state),
    Stream.runHead,
    Effect.timeout("15 seconds"),
  );

const lookupQuota = Effect.fn("Test.lookupQuota")(function* (engine: Engine) {
  const storage = yield* engine.persistence.open({
    _tag: "Workspace",
    workspaceId: WS,
    userId: USER,
  });
  const entries = { templates: { tag: "saved", body: [] } };
  yield* storage.commitCache(CachePlanner.planRecord("lookups", "v1", 1, entries, 1));
  let fail = true;
  const persistence: LocalPersistenceService = {
    ...engine.persistence,
    open: (scope) =>
      engine.persistence.open(scope).pipe(
        Effect.map((db) => ({
          ...db,
          commitCache: (plan) => {
            if (fail && plan.putRecords[0]?.collection === "lookups") {
              fail = false;
              return Effect.fail(StorageQuota.make({}));
            }
            return db.commitCache(plan);
          },
        })),
      ),
  };
  const denied = { _tag: "Denied" } as const;
  const store = LocalEngineTesting.makeStore({
    ...engine,
    persistence,
    remote: {
      ...engine.remote,
      lookups: () =>
        Effect.succeed({
          templates: denied,
          workspace: denied,
          series: denied,
          branding: denied,
          bankAccounts: denied,
          taxDefaults: denied,
        }),
    },
  });
  const request = { workspaceId: WS, kind: "templates" } as const;
  const denial = yield* Effect.flip(store.lookup({ ...request, policy: "serverOnly" }));
  const offline = yield* Effect.flip(LocalEngineTesting.makeStore(engine).lookup(request));
  const checkpoint = yield* storage.readCheckpoint;
  return {
    denial: denial._tag,
    offline: offline._tag,
    checkpoint: Option.isSome(checkpoint),
    status: (yield* SubscriptionRef.get(engine.status)).backfill,
  };
});

/** Use a new engine on the same adapter after a failed second batch, then disconnect. */
export const olderDetails = Effect.fn("Test.olderDetails")(function* (
  adapter: Layer.Layer<LocalPersistence>,
) {
  const { tab, origin, server, clock } = yield* setup();
  const calls: string[] = [];
  const network = yield* Ref.make({ online: true, interrupt: true });
  const remote: LocalRemoteService = {
    ...tab.engine.remote,
    list: (_ws, collection, query) =>
      network.pipe(
        Ref.get,
        Effect.flatMap((connection) => {
          if (!connection.online) return Effect.fail(UiError.offline);
          const index =
            "cursor" in query && query.cursor !== undefined
              ? Number(Str.slice(1)(query.cursor))
              : 0;
          let ids: ReadonlyArray<string> = [];
          if (collection === "documents") {
            ids = Arr.makeBy(9, documentId);
          } else if (collection === "expenses") {
            ids = Arr.makeBy(9, (n) => expenseId(index, n));
          }
          const items =
            collection === "documents"
              ? Arr.map(ids, documentSummary)
              : Arr.map(ids, expenseSummary);
          const nextCursor = index < 10 && collection === "expenses" ? `p${index + 1}` : null;
          return Effect.succeed({
            _tag: "Fresh" as const,
            ids,
            revisions: Arr.map(ids, () => 1),
            tag: "tag",
            body: collection === "priceListItems" ? [] : { items, nextCursor },
          });
        }),
      ),
    get: (_ws, collection, id) =>
      network.pipe(
        Ref.get,
        Effect.flatMap((connection) => {
          calls.push(id);
          if (!connection.online || (connection.interrupt && id === expenseId(0, 8)))
            return Effect.fail(UiError.offline);
          return Effect.succeed({
            _tag: "Found" as const,
            revision: 1,
            body: collection === "documents" ? draft(id) : expenseView(id),
          });
        }),
      ),
  };
  yield* Effect.gen(function* () {
    const persistence = yield* LocalPersistence;
    const initial = LocalEngineTesting.makeSession({ ...tab.engine, persistence, remote });
    yield* initial.sync(WS);
    yield* waitFor(initial, "interrupted");
  }).pipe(Effect.provide(adapter));
  return yield* Effect.gen(function* () {
    const persistence = yield* LocalPersistence;
    yield* Ref.set(network, { online: true, interrupt: false });
    const next = yield* Fake.openTab(origin, server, clock);
    const engine = { ...next.engine, persistence, remote };
    const session = LocalEngineTesting.makeSession(engine);
    yield* session.activate(USER);
    yield* session.sync(WS);
    yield* LocalEngineTesting.tick(engine);
    yield* waitFor(session, "complete");
    const quota = yield* lookupQuota(engine);

    yield* Ref.set(network, { online: false, interrupt: false });
    const store = LocalEngineTesting.makeStore(engine);
    const first = yield* store.list({
      workspaceId: WS,
      collection: "expenses",
      query: { limit: 50 },
      localOffset: 0,
    });
    if (first.nextLocalOffset === undefined) return yield* Effect.fail(UiError.offline);
    const second = yield* store.list({
      workspaceId: WS,
      collection: "expenses",
      query: { limit: 50 },
      localOffset: first.nextLocalOffset,
    });
    const detail = yield* store.get({
      workspaceId: WS,
      collection: "expenses",
      id: expenseId(10, 8),
    });
    const olderDraft = yield* store.get({
      workspaceId: WS,
      collection: "documents",
      id: documentId(8),
    });
    const firstItem = second.value.items[0];
    return {
      quota,
      offset: first.nextLocalOffset,
      firstOnSecondPage:
        firstItem === undefined
          ? undefined
          : { id: String(firstItem.id), status: firstItem.status },
      cursor: second.value.nextCursor,
      draft: String(olderDraft.value.id),
      source: detail.source,
      status: detail.value.status,
      total: (yield* store.snapshot(WS)).expenses.length,
      firstReads: Arr.filter(calls, (id) => id === expenseId(0, 0)).length,
    };
  }).pipe(Effect.provide(adapter));
});

export const reopenRedaction = (adapter: Layer.Layer<KeyValue>) =>
  Effect.gen(function* () {
    const scope = { _tag: "Workspace", workspaceId: WS, userId: USER } as const;
    const start = Effect.gen(function* () {
      const { tab } = yield* setup();
      const keyValue = yield* KeyValue;
      return { ...tab.engine, keyValue };
    }).pipe(Effect.provide(adapter));
    const first = yield* start;
    const saved = yield* Tracking.markRedaction(first, scope);
    const restarted = yield* start;
    const before = yield* Tracking.snapshotsAllowed(restarted, scope);
    yield* Tracking.clearRedaction(restarted, scope);
    const after = yield* Tracking.snapshotsAllowed(restarted, scope);
    return { saved, before, after };
  });
