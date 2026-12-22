import { describe, expect, test } from "bun:test";
import { Api } from "@kvitbit/api-contract";
import {
  BankAccountId,
  BankMovementId,
  ContactId,
  CurrencyCode,
  DocumentId,
  PaymentId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import type * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Str from "effect/String";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import { Paged } from "../../src/api/remote";
import { ok } from "../../src/api/result";
import { stringifyJson } from "../../src/json";
import {
  CachePlanner,
  emptyCache,
  type Intent,
  intentPhase,
  isDeferredIntent,
  isSyncSurfaceIntent,
  type LocalRemoteService,
  onlineClient,
  overlayRecords,
  recordSyncState,
  type StoreNotice,
} from "../../src/local";
import { EngineContext } from "../../src/local/engine/context";
import { LocalEngineTesting } from "../../src/testing";
import { Fake, run, setup, USER, WS } from "./support";

const ACCOUNT_ID = BankAccountId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e11");
const MOVEMENT_ID = BankMovementId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e21");
const DOC_1 = DocumentId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e31");
const DOC_2 = DocumentId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e32");
const CONTACT_1 = ContactId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e41");
const PAYMENT_1 = PaymentId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e51");
const SCOPE = { _tag: "Workspace", userId: USER, workspaceId: WS } as const;
const T0 = 1_700_000_000_000;
const zeroMoney = { amount: "0", currency: "CZK" };

const movementDetailJson = (
  id: string,
  overrides: Readonly<Record<string, Schema.Json>> = {},
): Readonly<Record<string, Schema.Json>> => ({
  id,
  bankAccountId: ACCOUNT_ID,
  bankProvider: "fio",
  direction: "in",
  amount: { amount: "1000", currency: "CZK" },
  allocatedAmount: { amount: "0", currency: "CZK" },
  ignoredAmount: { amount: "0", currency: "CZK" },
  remainingAmount: { amount: "1000", currency: "CZK" },
  bookedOn: "2026-12-18",
  variableSymbol: "20260001",
  constantSymbol: null,
  specificSymbol: null,
  counterpartyAccount: "123456/2010",
  counterpartyName: "Acme s.r.o.",
  message: "Faktura 2026-0001",
  providerRef: "fio-999",
  status: "unmatched",
  reviewReason: "unmatched",
  ignoreReason: null,
  linkedCount: 0,
  primaryTargetLabel: null,
  revision: 1,
  createdAt: "2026-12-18T08:00:00Z",
  updatedAt: "2026-12-18T08:00:00Z",
  allocations: [],
  candidates: [],
  possibleDuplicate: null,
  ...overrides,
});

const documentViewJson = (
  id: string,
  overrides: Readonly<Record<string, Schema.Json>> = {},
): Readonly<Record<string, Schema.Json>> => ({
  id,
  kind: "invoice",
  number: "2026-0001",
  status: "issued",
  locked: false,
  settlement: "unpaid",
  overdue: false,
  revision: 2,
  taxDocument: false,
  contact: {
    contactId: CONTACT_1,
    name: "Acme s.r.o.",
    ico: null,
    dic: null,
    legalForm: null,
    address: { street: null, city: null, postalCode: null, country: "CZ" },
    billingEmails: [],
  },
  issuer: {
    workspaceId: WS,
    name: "Issuer s.r.o.",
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
  dates: { issuedOn: "2026-12-18", taxableSupplyOn: null, dueOn: "2027-01-01" },
  paymentMethod: "bank_transfer",
  lines: [],
  totals: {
    buckets: [],
    net: zeroMoney,
    vat: zeroMoney,
    roundingAdjustment: zeroMoney,
    gross: zeroMoney,
    vatCzk: null,
  },
  fx: null,
  statutoryNotes: [],
  paymentQr: null,
  related: [],
  share: null,
  deliveries: [],
  ...overrides,
});

const paymentViewJson = (id: string, docId: string) => ({
  id,
  revision: 1,
  target: { document: docId },
  amount: { amount: "1000", currency: "CZK" },
  paidOn: "2026-12-18",
  method: "bank_transfer",
  note: null,
  bankMovementId: null,
  taxDocument: null,
  createdAt: "2026-12-18T08:00:00Z",
});

const jsonResponse = <A>(
  request: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  body: A,
  status = 200,
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(stringifyJson(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );

const makeOnlineEngine = (
  handler: (
    request: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse>,
) =>
  Effect.gen(function* () {
    const base = yield* setup();
    const http = HttpClient.make(handler);
    const client = yield* HttpApiClient.make(Api, { baseUrl: "http://fake" }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    const remote: LocalRemoteService = {
      ...base.tab.engine.remote,
      online: (guard, intercept) => onlineClient(guard)(client, intercept),
    };
    const engine = { ...base.tab.engine, remote };
    return {
      ...base,
      engine,
      store: LocalEngineTesting.makeStore(engine),
      session: LocalEngineTesting.makeSession(engine),
    };
  });

const drainSub = <A>(sub: PubSub.Subscription<A>) =>
  PubSub.takeAll(sub).pipe(
    Effect.timeoutOption("20 millis"),
    Effect.map(Option.getOrElse(() => Arr.empty<A>())),
  );
const makeIntent = (overrides: Partial<Intent> = {}): Intent => ({
  id: "intent-1",
  kind: "contacts.update",
  scope: SCOPE,
  aggregate: `contact:${CONTACT_1}`,
  target: { _tag: "Server", id: CONTACT_1 },
  requestKey: "rk-1",
  expectedRevision: 1,
  payload: {},
  attempts: 0,
  firstSentAt: null,
  createdAt: T0,
  seq: 1,
  state: { _tag: "Queued" },
  ...overrides,
});

describe("ADR-0018 Decision 1: unified online interception & write-through", () => {
  test("direct, custom wrapper, nested, and multi-record confirms commit and publish before resolving", async () => {
    const result = await run(
      Effect.gen(function* () {
        let issuedDocs: ReadonlyArray<Readonly<Record<string, Schema.Json>>> = [
          documentViewJson(DOC_2, { kind: "payment_tax_document", revision: 1 }),
        ];
        const { engine, store, session } = yield* makeOnlineEngine((request) => {
          const path = new URL(request.url).pathname;
          if (Str.endsWith(`/bank-movements/${MOVEMENT_ID}/ignore`)(path)) {
            return Effect.succeed(
              jsonResponse(
                request,
                movementDetailJson(MOVEMENT_ID, { status: "ignored", revision: 2 }),
              ),
            );
          }
          if (Str.endsWith(`/bank-movements/${MOVEMENT_ID}/allocate`)(path)) {
            return Effect.succeed(
              jsonResponse(
                request,
                movementDetailJson(MOVEMENT_ID, { status: "matched", revision: 3 }),
              ),
            );
          }
          if (Str.endsWith(`/documents/${DOC_1}`)(path) && request.method === "GET") {
            return Effect.succeed(
              jsonResponse(request, documentViewJson(DOC_1, { status: "issued", revision: 2 })),
            );
          }
          if (Str.endsWith(`/documents/${DOC_1}`)(path) && request.method === "PATCH") {
            return Effect.succeed(
              jsonResponse(request, documentViewJson(DOC_1, { status: "issued", revision: 3 })),
            );
          }
          if (Str.endsWith(`/documents/${DOC_1}/cancel`)(path)) {
            return Effect.succeed(
              jsonResponse(request, {
                document: documentViewJson(DOC_1, { status: "cancelled", revision: 4 }),
                creditNote: documentViewJson(DOC_2, { kind: "credit_note", revision: 1 }),
              }),
            );
          }
          if (Str.endsWith(`/contacts/${CONTACT_1}/refresh`)(path)) {
            return Effect.succeed(
              jsonResponse(request, {
                outcome: "updated",
                contact: Fake.contactBody(CONTACT_1, 5, "Refreshed Name"),
              }),
            );
          }
          if (Str.endsWith("/payments")(path) && request.method === "POST") {
            return Effect.succeed(
              jsonResponse(
                request,
                {
                  payment: paymentViewJson(PAYMENT_1, DOC_1),
                  settlement: "paid",
                  issued: issuedDocs,
                },
                201,
              ),
            );
          }
          return Effect.succeed(jsonResponse(request, {}, 404));
        });

        yield* session.sync(WS);
        const storage = yield* engine.persistence.open(SCOPE);
        const sub = yield* PubSub.subscribe(engine.changes);

        yield* store.online((api) =>
          api.bankMovements.ignore({
            params: { workspaceId: WS, movementId: MOVEMENT_ID },
            headers: { "if-match": '"1"' },
            payload: {},
          }),
        );
        const cachedAfterIgnore = yield* storage.readRecord("bankMovements", MOVEMENT_ID);
        const ignoreEvents = yield* PubSub.takeAll(sub);

        const money = {
          amount: BigDecimal.fromNumberUnsafe(100),
          currency: CurrencyCode.make("CZK"),
        };
        yield* store.online((api) =>
          api.bankMovements.allocate({
            params: { workspaceId: WS, movementId: MOVEMENT_ID },
            headers: { "if-match": '"2"' },
            payload: { allocations: [{ target: { document: DOC_1 }, amount: money }] },
          }),
        );
        const cachedAfterAllocate = yield* storage.readRecord("bankMovements", MOVEMENT_ID);
        yield* PubSub.takeAll(sub);

        yield* store.online((api) =>
          api.documents.edit({
            status: "issued",
            params: { workspaceId: WS, documentId: DOC_1 },
            headers: { "if-match": '"2"' },
            payload: { note: "edited" },
          }),
        );
        const cachedAfterIssuedEdit = yield* storage.readRecord("documents", DOC_1);
        yield* PubSub.takeAll(sub);

        yield* store.online((api) =>
          api.documents.cancel({
            params: { workspaceId: WS, documentId: DOC_1 },
            headers: {},
            payload: { reason: "mistake" },
          }),
        );
        const cachedCancelled = yield* storage.readRecord("documents", DOC_1);
        const cachedCreditNote = yield* storage.readRecord("documents", DOC_2);
        yield* PubSub.takeAll(sub);

        yield* store.online((api) =>
          api.addressBooks.refresh({ params: { workspaceId: WS, contactId: CONTACT_1 } }),
        );
        const cachedRefreshed = yield* storage.readRecord("contacts", CONTACT_1);
        yield* PubSub.takeAll(sub);

        yield* store.online((api) =>
          api.payments.record({
            params: { workspaceId: WS },
            headers: {},
            payload: { target: { document: DOC_1 } },
          }),
        );
        const paymentIssuedEvents = yield* PubSub.takeAll(sub);

        issuedDocs = [];
        yield* store.online((api) =>
          api.payments.record({
            params: { workspaceId: WS },
            headers: {},
            payload: { target: { document: DOC_1 } },
          }),
        );
        const paymentEmptyEvents = yield* drainSub(sub);

        return {
          ignoreRev: Option.map(cachedAfterIgnore, (r) => ({ rev: r.revision, stale: r.stale })),
          ignorePublished: Arr.some(
            ignoreEvents,
            (e) => e._tag === "Cache" && e.collections.includes("bankMovements"),
          ),
          allocateRev: Option.map(cachedAfterAllocate, (r) => r.revision),
          issuedEditRev: Option.map(cachedAfterIssuedEdit, (r) => r.revision),
          cancelledRev: Option.map(cachedCancelled, (r) => r.revision),
          creditNoteRev: Option.map(cachedCreditNote, (r) => r.revision),
          refreshedRev: Option.map(cachedRefreshed, (r) => r.revision),
          paymentIssuedPublished: Arr.some(
            paymentIssuedEvents,
            (e) => e._tag === "Cache" && e.collections.includes("documents"),
          ),
          paymentEmptyPublished: Arr.some(
            paymentEmptyEvents,
            (e) => e._tag === "Cache" && e.collections.includes("documents"),
          ),
        };
      }).pipe(Effect.scoped),
    );

    expect(result).toEqual({
      ignoreRev: Option.some({ rev: 2, stale: false }),
      ignorePublished: true,
      allocateRev: Option.some(3),
      issuedEditRev: Option.some(3),
      cancelledRev: Option.some(4),
      creditNoteRev: Option.some(1),
      refreshedRev: Option.some(5),
      paymentIssuedPublished: true,
      paymentEmptyPublished: false,
    });
  });

  test("marks write-through record stale when feed checkpoint advances while in flight (readAt guard)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { engine, store, session } = yield* makeOnlineEngine((request) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            return jsonResponse(
              request,
              movementDetailJson(MOVEMENT_ID, { status: "ignored", revision: 2 }),
            );
          }),
        );

        yield* session.sync(WS);
        const storage = yield* engine.persistence.open(SCOPE);
        const fiber = yield* Effect.forkScoped(
          store.online((api) =>
            api.bankMovements.ignore({
              params: { workspaceId: WS, movementId: MOVEMENT_ID },
              headers: { "if-match": '"1"' },
              payload: {},
            }),
          ),
        );
        yield* Deferred.await(started);

        yield* storage.commitCache(
          CachePlanner.planChanges(
            { _tag: "Page", changes: [], nextCursor: "1", hasMore: false, tag: "f1" },
            "0",
            T0 + 10,
          ),
        );
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(fiber);

        return yield* storage.readRecord("bankMovements", MOVEMENT_ID);
      }).pipe(Effect.scoped),
    );

    expect(Option.map(result, (r) => ({ rev: r.revision, stale: r.stale }))).toEqual(
      Option.some({ rev: 2, stale: true }),
    );
  });

  test("ephemeral session and unanchored stored session (sentAt === null) skip storage writes and announce in-tab only", async () => {
    const result = await run(
      Effect.gen(function* () {
        // 1. Stored session BEFORE any checkpoint (sentAt === null): skips storage writes, announces in-tab.
        const storedCtx = yield* makeOnlineEngine((request) =>
          Effect.succeed(
            jsonResponse(
              request,
              movementDetailJson(MOVEMENT_ID, { status: "ignored", revision: 2 }),
            ),
          ),
        );
        const storedNoticeSub = yield* PubSub.subscribe(storedCtx.origin.notices);
        const storedChangeSub = yield* PubSub.subscribe(storedCtx.engine.changes);
        // Inspect immediately after the endpoint resolves, before LocalEngine.online forks syncWorkspace.
        const unanchored = yield* storedCtx.store.online((api) =>
          Effect.gen(function* () {
            const reply = yield* api.bankMovements.ignore({
              params: { workspaceId: WS, movementId: MOVEMENT_ID },
              headers: { "if-match": '"1"' },
              payload: {},
            });
            const changes = yield* drainSub(storedChangeSub);
            const notices = yield* drainSub(storedNoticeSub);
            const dbs = yield* Ref.get(storedCtx.origin.databases);
            const stored = dbs
              .get(`kvitbit-web:${USER}:ws:${WS}`)
              ?.cache.records.get(`bankMovements/${MOVEMENT_ID}`);
            return {
              rev: reply.revision,
              stored: stored ?? null,
              announced: Arr.some(
                changes,
                (e) => e._tag === "Cache" && e.collections.includes("bankMovements"),
              ),
              crossTabCacheNotice: Arr.some(notices, (n) => n.notice.store === "cache"),
            };
          }),
        );

        // 2. Ephemeral session (mayCache === false): skips storage writes, announces in-tab only.
        const ephCtx = yield* makeOnlineEngine((request) =>
          Effect.succeed(
            jsonResponse(
              request,
              movementDetailJson(MOVEMENT_ID, { status: "ignored", revision: 3 }),
            ),
          ),
        );
        yield* ephCtx.session.activate(USER, { ephemeral: true });
        const ephNoticeSub = yield* PubSub.subscribe(ephCtx.origin.notices);
        const ephChangeSub = yield* PubSub.subscribe(ephCtx.engine.changes);
        const ephReply = yield* ephCtx.store.online((api) =>
          api.bankMovements.ignore({
            params: { workspaceId: WS, movementId: MOVEMENT_ID },
            headers: { "if-match": '"2"' },
            payload: {},
          }),
        );
        const ephChanges = yield* drainSub(ephChangeSub);
        const ephNotices = yield* drainSub(ephNoticeSub);
        const peerNotices: Array<StoreNotice> = Arr.map(ephNotices, (n) => n.notice);
        const ephDbs = yield* Ref.get(ephCtx.origin.databases);

        return {
          storedUnanchoredRev: unanchored.rev,
          unanchoredStored: unanchored.stored,
          unanchoredAnnounced: unanchored.announced,
          unanchoredCrossTabCacheNotice: unanchored.crossTabCacheNotice,
          ephemeralRev: ephReply.revision,
          ephemeralAnnounced: Arr.some(
            ephChanges,
            (e) => e._tag === "Cache" && e.collections.includes("bankMovements"),
          ),
          ephemeralCrossTabCacheNotice: Arr.some(peerNotices, (n) => n.store === "cache"),
          ephemeralWroteDb: ephDbs.size > 0,
        };
      }).pipe(Effect.scoped),
    );

    expect(result).toEqual({
      storedUnanchoredRev: 2,
      unanchoredStored: null,
      unanchoredAnnounced: true,
      unanchoredCrossTabCacheNotice: false,
      ephemeralRev: 3,
      ephemeralAnnounced: true,
      ephemeralCrossTabCacheNotice: false,
      ephemeralWroteDb: false,
    });
  });

  test("S8 pinning: CachePlanner.planChanges marks every upserted feed record stale even at equal revision", () => {
    const base = CachePlanner.applyCachePlan(
      emptyCache,
      CachePlanner.planRecord("contacts", CONTACT_1, 3, Fake.contactBody(CONTACT_1, 3, "v3"), T0),
    );
    const anchored = CachePlanner.applyCachePlan(base, CachePlanner.planCheckpoint("0", null, T0));
    const afterEqualRev = CachePlanner.applyCachePlan(
      anchored,
      CachePlanner.planChanges(
        {
          _tag: "Page",
          changes: [{ seq: 1, collection: "contacts", id: CONTACT_1, op: "upsert", revision: 3 }],
          nextCursor: "1",
          hasMore: false,
          tag: "f1",
        },
        "0",
        T0 + 1,
      ),
    );
    expect(afterEqualRev.records.get(CachePlanner.recordKey("contacts", CONTACT_1))?.stale).toBe(
      true,
    );
  });
});

describe("ADR-0018 Decision 2: atomic settle, outbox-before-cache, create continuity, refetch dedup", () => {
  test("create-to-list continuity keeps a newly confirmed create visible before the next server list", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        yield* tab.session.sync(WS);
        // Prime cached contacts list (empty).
        const initialList = yield* tab.store.list({
          workspaceId: WS,
          collection: "contacts",
          query: {},
        });
        expect(initialList.value.items).toHaveLength(0);

        // Create a contact online (drains atomically, marks contacts list stale, records recentCreate).
        const written = yield* tab.store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Freshly Created", roles: ["customer"], address: {} },
        });
        expect(written._tag).toBe("Confirmed");
        const createdId = written._tag === "Confirmed" ? written.value.id : "";

        // Go offline so cacheFirst serves the stale cached list page without a server refresh.
        server.up = false;
        const afterConfirm = yield* tab.store.list({
          workspaceId: WS,
          collection: "contacts",
          query: {},
          policy: "cacheFirst",
        });

        return {
          createdId,
          pendingCount: afterConfirm.pending.length,
          idsInList: Arr.map(afterConfirm.value.items, (c): string => c.id),
        };
      }),
    );

    expect(result.pendingCount).toBe(0);
    expect(result.idsInList).toContain(result.createdId);
  });
});

describe("ADR-0018 Decision 3: awaited lease, deferred counts, and pure presentation projections", () => {
  test("offline write is immediately deferred (0 ms), online fast write stays awaited until settled, unmount does not drop lease", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { origin, tab, server } = yield* setup();
        const sendStarted = yield* Deferred.make<void>();
        const releaseSend = yield* Deferred.make<void>();

        const gatedRemote: LocalRemoteService = {
          ...tab.engine.remote,
          send: (intent, targetId, stillCurrent) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sendStarted, undefined);
              yield* Deferred.await(releaseSend);
              return yield* tab.engine.remote.send(intent, targetId, stillCurrent);
            }),
        };
        const engine = { ...tab.engine, remote: gatedRemote };
        const store = LocalEngineTesting.makeStore(engine);

        // 1. Online write while slow: enters awaited before publish -> deferred=0, unsynced=1.
        const caller = yield* Effect.forkScoped(
          store.write("contacts.create", {
            workspaceId: WS,
            payload: { name: "Online Co", roles: ["customer"], address: {} },
          }),
        );
        yield* Deferred.await(sendStarted);
        const duringOnline = yield* SubscriptionRef.get(engine.status);
        const awaitedDuring = yield* store.awaited;

        // Interrupt caller (simulates screen unmount during fast send) -> lease MUST stay held.
        yield* Fiber.interrupt(caller);
        const duringAfterUnmount = yield* SubscriptionRef.get(engine.status);
        const awaitedAfterUnmount = yield* store.awaited;

        // Release send -> settles and releases awaited.
        yield* Deferred.succeed(releaseSend, undefined);
        let settledStatus = yield* SubscriptionRef.get(engine.status);
        for (
          let i = 0;
          i < 60 && (settledStatus.unsynced > 0 || (yield* store.awaited).size > 0);
          i++
        ) {
          yield* Effect.sleep("5 millis");
          settledStatus = yield* SubscriptionRef.get(engine.status);
        }
        const awaitedAfterConfirm = yield* store.awaited;

        // 2. Offline write: never enters awaited -> immediately deferred=1, unsynced=1.
        yield* Ref.set(origin.online, false);
        server.up = false;
        yield* store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Offline Co", roles: ["customer"], address: {} },
        });
        const duringOffline = yield* SubscriptionRef.get(engine.status);

        // 3. Offline ack write: counted in unsynced (2), excluded from deferred (still 1).
        yield* store.write("notifications.markRead", { id: "notif-1" });
        const withOfflineAck = yield* SubscriptionRef.get(engine.status);

        return {
          duringOnline: {
            unsynced: duringOnline.unsynced,
            deferred: duringOnline.deferred,
            attention: duringOnline.attention,
          },
          awaitedCountDuring: awaitedDuring.size,
          duringAfterUnmountDeferred: duringAfterUnmount.deferred,
          awaitedCountAfterUnmount: awaitedAfterUnmount.size,
          settledUnsynced: settledStatus.unsynced,
          settledDeferred: settledStatus.deferred,
          awaitedCountAfterConfirm: awaitedAfterConfirm.size,
          duringOffline: {
            unsynced: duringOffline.unsynced,
            deferred: duringOffline.deferred,
            attention: duringOffline.attention,
          },
          withOfflineAck: {
            unsynced: withOfflineAck.unsynced,
            deferred: withOfflineAck.deferred,
            attention: withOfflineAck.attention,
          },
        };
      }).pipe(Effect.scoped),
    );

    expect(result).toEqual({
      duringOnline: { unsynced: 1, deferred: 0, attention: 0 },
      awaitedCountDuring: 1,
      duringAfterUnmountDeferred: 0,
      awaitedCountAfterUnmount: 1,
      settledUnsynced: 0,
      settledDeferred: 0,
      awaitedCountAfterConfirm: 0,
      duringOffline: { unsynced: 1, deferred: 1, attention: 0 },
      withOfflineAck: { unsynced: 2, deferred: 1, attention: 0 },
    });
  });

  test("pure phase & overlayRecords keep confirmed rows in place and surface stuck ack intents only in attention", () => {
    const awaited = new Set(["i-send", "i-attn"]);
    const sending = makeIntent({ id: "i-send", state: { _tag: "InFlight", since: T0 } });
    const deferred = makeIntent({ id: "i-def", state: { _tag: "Queued" } });
    const attention = makeIntent({
      id: "i-attn",
      state: { _tag: "Stale", reason: "revisionChanged" },
    });
    const ackQueued = makeIntent({
      id: "i-ack",
      kind: "notifications.markRead",
      aggregate: "notification:1",
      target: null,
      state: { _tag: "Queued" },
    });
    const ackBlocked = makeIntent({
      ...ackQueued,
      id: "i-ack-blk",
      state: { _tag: "Blocked", reason: "rejected", status: 422, code: null },
    });

    // attention takes precedence over awaited.
    expect(intentPhase(sending, awaited)).toBe("sending");
    expect(intentPhase(deferred, awaited)).toBe("deferred");
    expect(intentPhase(attention, awaited)).toBe("attention");
    expect(isDeferredIntent(ackQueued, awaited)).toBe(false);
    expect(isSyncSurfaceIntent(ackQueued, awaited)).toBe(false);
    expect(isSyncSurfaceIntent(ackBlocked, awaited)).toBe(true);
    expect(recordSyncState([sending, deferred], awaited)).toBe("deferred");
    expect(recordSyncState([sending, attention], awaited)).toBe("attention");

    const createId = "01932f5e-7b6a-7c3d-8e9f-0a1b2c3d9999";
    const pendingCreate = makeIntent({
      id: "i-create",
      kind: "contacts.create",
      aggregate: `contact:${createId}`,
      target: null,
      state: { _tag: "Queued" },
    });
    const overlaid = overlayRecords({
      records: [
        { id: CONTACT_1, name: "Confirmed" },
        { id: "c-other", name: "Clean" },
      ],
      pending: [deferred, pendingCreate],
      awaited,
    });
    expect(
      Arr.map(overlaid, (row) => ({
        id: row.id,
        hasRecord: row.record !== null,
        sync: row.sync,
      })),
    ).toEqual([
      { id: createId, hasRecord: false, sync: "deferred" },
      { id: CONTACT_1, hasRecord: true, sync: "deferred" },
      { id: "c-other", hasRecord: true, sync: "synced" },
    ]);
  });

  test("awaited lease releases on network failure and session boundaries, keeping deferred + attention <= unsynced", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();

        // 1. Online write that hits a network error -> lands in Backoff -> lease releases -> deferred = 1.
        server.up = false;
        const failedWrite = yield* tab.store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Retry Co", roles: ["customer"], address: {} },
        });
        const afterFailureStatus = yield* SubscriptionRef.get(tab.engine.status);
        const awaitedAfterFailure = yield* tab.store.awaited;

        // 2. Slow online write interrupted by sessionLost -> awaited clears immediately.
        server.up = true;
        const sendStarted = yield* Deferred.make<void>();
        const releaseSend = yield* Deferred.make<void>();
        const gatedRemote: LocalRemoteService = {
          ...tab.engine.remote,
          send: (intent, targetId, stillCurrent) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sendStarted, undefined);
              yield* Deferred.await(releaseSend);
              return yield* tab.engine.remote.send(intent, targetId, stillCurrent);
            }),
        };
        const engine = { ...tab.engine, remote: gatedRemote };
        const store = LocalEngineTesting.makeStore(engine);
        const session = LocalEngineTesting.makeSession(engine);

        const slowFiber = yield* Effect.forkScoped(
          store.write("contacts.create", {
            workspaceId: WS,
            payload: { name: "Boundary Co", roles: ["customer"], address: {} },
          }),
        );
        yield* Deferred.await(sendStarted);
        const awaitedBeforeLoss = (yield* store.awaited).size;
        yield* session.onSessionLost;
        const awaitedAfterLoss = (yield* store.awaited).size;
        const statusAfterLoss = yield* SubscriptionRef.get(engine.status);
        yield* Deferred.succeed(releaseSend, undefined);
        yield* Fiber.interrupt(slowFiber);

        return {
          failedTag: failedWrite._tag,
          afterFailure: {
            unsynced: afterFailureStatus.unsynced,
            deferred: afterFailureStatus.deferred,
            attention: afterFailureStatus.attention,
          },
          awaitedAfterFailure: awaitedAfterFailure.size,
          awaitedBeforeLoss,
          awaitedAfterLoss,
          invariantAfterLoss:
            statusAfterLoss.deferred + statusAfterLoss.attention <= statusAfterLoss.unsynced,
        };
      }).pipe(Effect.scoped),
    );

    expect(result.failedTag).toBe("Queued");
    expect(result.afterFailure).toEqual({ unsynced: 1, deferred: 1, attention: 0 });
    expect(result.awaitedAfterFailure).toBe(0);
    expect(result.awaitedBeforeLoss).toBeGreaterThanOrEqual(1);
    expect(result.awaitedAfterLoss).toBe(0);
    expect(result.invariantAfterLoss).toBe(true);
  });

  test("refreshStatus serializes concurrent reads so a slow older read cannot overwrite a newer status", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        const firstReadEntered = yield* Deferred.make<void>();
        const releaseFirstRead = yield* Deferred.make<void>();
        const callCount = yield* Ref.make(0);

        const slowPersistence = {
          ...tab.engine.persistence,
          open: (targetScope: Parameters<typeof tab.engine.persistence.open>[0]) =>
            Effect.map(tab.engine.persistence.open(targetScope), (openedStorage) => ({
              ...openedStorage,
              readOutbox: Effect.gen(function* () {
                const n = yield* Ref.updateAndGet(callCount, (c) => c + 1);
                if (n === 1) {
                  yield* Deferred.succeed(firstReadEntered, undefined);
                  yield* Deferred.await(releaseFirstRead);
                }
                return yield* openedStorage.readOutbox;
              }),
            })),
        };
        const engine = { ...tab.engine, persistence: slowPersistence };

        // Enqueue one intent so first refresh sees 1 unsynced intent.
        yield* tab.store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "First", roles: ["customer"], address: {} },
        });
        // Wait until drained to 0, then enqueue offline so 1 sits in outbox.
        const scope = { _tag: "Workspace" as const, userId: USER, workspaceId: WS };
        const storage = yield* tab.engine.persistence.open(scope);
        const intent = makeIntent({ id: "i-race", state: { _tag: "Queued" } });
        yield* storage.updateOutbox(() => [[intent], undefined] as const);

        // Start refresh #1 (blocks inside updateEffect holding the SubscriptionRef serialization).
        const first = yield* Effect.forkScoped(EngineContext.refreshStatus(engine));
        yield* Deferred.await(firstReadEntered);

        // Clear outbox before refresh #2 runs, then fork refresh #2 and release #1.
        yield* storage.updateOutbox(() => [[], undefined] as const);
        const second = yield* Effect.forkScoped(EngineContext.refreshStatus(engine));
        yield* Deferred.succeed(releaseFirstRead, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);

        const finalStatus = yield* SubscriptionRef.get(engine.status);
        return { unsynced: finalStatus.unsynced, deferred: finalStatus.deferred };
      }).pipe(Effect.scoped),
    );

    expect(result).toEqual({ unsynced: 0, deferred: 0 });
  });

  test("awaited lease is released when caller is interrupted during publish before drainFor forks", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        const armed = yield* Ref.make(false);
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const persistence: typeof tab.engine.persistence = {
          ...tab.engine.persistence,
          open: (scope) =>
            Effect.map(tab.engine.persistence.open(scope), (storage) => ({
              ...storage,
              updateOutbox: (f) => Effect.tap(storage.updateOutbox(f), () => Ref.set(armed, true)),
              readOutbox: Effect.gen(function* () {
                if (yield* Ref.getAndSet(armed, false)) {
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(release);
                }
                return yield* storage.readOutbox;
              }),
            })),
        };
        const engine = { ...tab.engine, persistence };
        const store = LocalEngineTesting.makeStore(engine);

        const caller = yield* Effect.forkScoped(
          store.write("contacts.create", {
            workspaceId: WS,
            payload: { name: "Interrupted Co", roles: ["customer"], address: {} },
          }),
        );
        yield* Deferred.await(entered);
        const awaitedWhileBlocked = (yield* store.awaited).size;
        const interrupter = yield* Effect.forkScoped(Fiber.interrupt(caller), {
          startImmediately: true,
        });
        yield* Effect.sleep("10 millis");
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(interrupter);

        // Next write with server unreachable must leave zero leaked awaited leases.
        server.up = false;
        yield* store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Second Co", roles: ["customer"], address: {} },
        });
        const status = yield* SubscriptionRef.get(engine.status);
        return {
          awaitedWhileBlocked,
          awaitedFinal: (yield* store.awaited).size,
          unsynced: status.unsynced,
          deferred: status.deferred,
          attention: status.attention,
        };
      }).pipe(Effect.scoped),
    );

    expect(result.awaitedWhileBlocked).toBe(1);
    expect(result.awaitedFinal).toBe(0);
    expect(result.deferred).toBe(result.unsynced - result.attention);
  });

  test("confirmed create sorting onto page 2 is not duplicated across pages after page 1 refreshes", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        const other = ContactId.make("01932f5e-7b6a-7c3d-8e9f-aaaaaaaaaaaa");
        Fake.serverPut(server, other, "Alpha");
        const paged: LocalRemoteService = {
          ...tab.engine.remote,
          list: (workspaceId, collection, query, ifNoneMatch) => {
            if (collection !== "contacts") {
              return tab.engine.remote.list(workspaceId, collection, query, ifNoneMatch);
            }
            const rows = [...server.contacts.values()].sort((a, b) =>
              Str.localeCompare(String(b.body["name"]))(String(a.body["name"])),
            );
            const rawCursor = Reflect.get(query, "cursor");
            const index = Predicate.isString(rawCursor) ? Number(rawCursor) : 0;
            const page = rows.slice(index, index + 1);
            const next = index + 1 < rows.length ? String(index + 1) : null;
            return Effect.succeed({
              _tag: "Fresh" as const,
              body: { items: Arr.map(page, (r) => r.body), nextCursor: next },
              ids: Arr.map(page, (r) => String(r.body["id"])),
              revisions: Arr.map(page, (r) => r.revision),
              tag: `p${index}-${server.feed.length}`,
            });
          },
        };
        const engine = { ...tab.engine, remote: paged };
        const store = LocalEngineTesting.makeStore(engine);
        const session = LocalEngineTesting.makeSession(engine);
        yield* session.sync(WS);

        const written = yield* store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Zeta", roles: ["customer"], address: {} },
        });
        const createdId = written._tag === "Confirmed" ? written.value.id : other;

        // Before refresh, cached stale page 1 still keeps the freshly confirmed create visible.
        server.up = false;
        const stalePage1 = yield* store.list({
          workspaceId: WS,
          collection: "contacts",
          query: {},
        });
        server.up = true;

        // Fresh server page 1 ([Alpha]) prunes creates settled before the request started.
        const fromServer = yield* store.list({
          workspaceId: WS,
          collection: "contacts",
          query: {},
          policy: "networkFirst",
        });
        const page1 = yield* store.list({ workspaceId: WS, collection: "contacts", query: {} });
        const page2 = yield* store.list({
          workspaceId: WS,
          collection: "contacts",
          query: { cursor: page1.value.nextCursor ?? "1" },
          policy: "networkFirst",
        });
        const shown = Arr.map([...page1.value.items, ...page2.value.items], (c) => c.id);
        return {
          createdId,
          staleIds: Arr.map(stalePage1.value.items, (c) => c.id),
          serverPage1: Arr.map(fromServer.value.items, (c) => c.id),
          duplicates: Arr.filter(shown, (id, i) => shown.indexOf(id) !== i),
        };
      }).pipe(Effect.scoped),
    );

    expect(result.staleIds).toContain(result.createdId);
    expect(result.serverPage1).not.toContain(result.createdId);
    expect(result.duplicates).toEqual([]);
  });

  test("listThrough overlays newer confirmed record-cache revisions after an edit (no After->Before->After)", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        Fake.serverPut(server, CONTACT_1, "Before");
        yield* tab.session.sync(WS);
        yield* tab.store.list({
          workspaceId: WS,
          collection: "contacts",
          query: {},
          policy: "networkFirst",
        });
        const written = yield* tab.store.write("contacts.update", {
          workspaceId: WS,
          contactId: CONTACT_1,
          expectedRevision: 1,
          payload: { name: "After" },
        });
        server.up = false;
        const after = yield* tab.store.list({ workspaceId: WS, collection: "contacts", query: {} });
        const got = yield* tab.store.get({
          workspaceId: WS,
          collection: "contacts",
          id: CONTACT_1,
        });
        return {
          written: written._tag,
          pending: after.pending.length,
          listRow: Arr.map(after.value.items, (c) => `${c.name}@${c.revision}`),
          record: `${got.value.name}@${got.value.revision}`,
        };
      }).pipe(Effect.scoped),
    );

    expect(result.written).toBe("Confirmed");
    expect(result.pending).toBe(0);
    expect(result.listRow).toEqual([result.record]);
  });

  test("a stale empty filtered page is not served merely because an unrelated create exists", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        yield* tab.session.sync(WS);
        // Warm an empty filtered query page.
        const initial = yield* tab.store.list({
          workspaceId: WS,
          collection: "contacts",
          query: { text: "nobody" },
          policy: "networkFirst",
        });
        // Confirm a create (marks lists stale and records recent create).
        yield* tab.store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Acme", roles: ["customer"], address: {} },
        });
        // Offline read of the stale empty filtered query must fail offline rather than claim empty.
        server.up = false;
        const filtered = yield* Effect.result(
          tab.store.list({ workspaceId: WS, collection: "contacts", query: { text: "nobody" } }),
        );
        return { initialCount: initial.value.items.length, filteredTag: filtered._tag };
      }).pipe(Effect.scoped),
    );

    expect(result.initialCount).toBe(0);
    expect(result.filteredTag).toBe("Failure");
  });

  test("ref-counted awaited lease stays held until all duplicate-key callers finish waiting", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        const sendEntered = yield* Deferred.make<void>();
        const releaseSend = yield* Deferred.make<void>();
        const gatedRemote: LocalRemoteService = {
          ...tab.engine.remote,
          send: (intent, targetId, stillCurrent) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(sendEntered, undefined);
              yield* Deferred.await(releaseSend);
              return yield* tab.engine.remote.send(intent, targetId, stillCurrent);
            }),
        };
        const engine = { ...tab.engine, remote: gatedRemote };
        const store = LocalEngineTesting.makeStore(engine);
        const key = "01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4eff";
        const input = {
          workspaceId: WS,
          requestKey: key,
          payload: { name: "Shared Key Co", roles: ["customer"] as const, address: {} },
        };

        const first = yield* Effect.forkScoped(store.write("contacts.create", input));
        yield* Deferred.await(sendEntered);
        // Offset the second caller by 4 s so the first caller's 10 s INTERACTIVE_WAIT expires first.
        yield* TestClock.adjust("4 seconds");
        const second = yield* Effect.forkScoped(store.write("contacts.create", input));
        yield* Effect.yieldNow;
        const countDuringBoth = yield* Ref.get(engine.awaited);
        const setDuringBoth = yield* store.awaited;

        // First waiter times out at 10 s and releases its count; second waiter must keep the lease held.
        yield* TestClock.adjust("7 seconds");
        const r1 = yield* Fiber.join(first);
        const countBetween = yield* Ref.get(engine.awaited);
        const setBetween = yield* store.awaited;

        yield* Deferred.succeed(releaseSend, undefined);
        const r2 = yield* Fiber.join(second);
        const setAfterBoth = yield* store.awaited;
        return {
          r1Tag: r1._tag,
          r2Tag: r2._tag,
          refCountBoth: Math.max(0, ...countDuringBoth.values()),
          setDuringBothSize: setDuringBoth.size,
          refCountBetween: Math.max(0, ...countBetween.values()),
          setBetweenSize: setBetween.size,
          setAfterBothSize: setAfterBoth.size,
        };
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
    );

    expect(result).toEqual({
      r1Tag: "Queued",
      r2Tag: "Confirmed",
      refCountBoth: 2,
      setDuringBothSize: 1,
      refCountBetween: 1,
      setBetweenSize: 1,
      setAfterBothSize: 0,
    });
  });

  test("write after engine.fibers closes returns Queued without hanging and leaks no awaited lease", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab } = yield* setup();
        const closedFibers = yield* Scope.make();
        yield* Scope.close(closedFibers, Exit.void);
        const engine = { ...tab.engine, fibers: closedFibers };
        const store = LocalEngineTesting.makeStore(engine);
        const written = yield* store
          .write("contacts.create", {
            workspaceId: WS,
            payload: { name: "Closed Scope Co", roles: ["customer"], address: {} },
          })
          .pipe(Effect.timeout("2 seconds"));
        const awaitedSize = (yield* store.awaited).size;
        return { tag: written._tag, awaitedSize };
      }).pipe(Effect.scoped),
    );

    expect(result).toEqual({ tag: "Queued", awaitedSize: 0 });
  });

  test("Paged.receive deduplicates by id and later-page create prune publishes a Cache notice", async () => {
    const step1 = Paged.init<{ readonly id: string; readonly name: string }, Record<string, never>>(
      {},
    );
    const afterPage1 = Paged.receive(
      step1.paged,
      step1.paged.seq,
      ok({
        value: {
          items: [
            { id: "bravo", name: "Bravo" },
            { id: "alpha", name: "Alpha" },
          ],
          nextCursor: "1",
        },
      }),
    );
    const more = Paged.loadMore(afterPage1.paged);
    const afterPage2 = Paged.receive(
      more.paged,
      more.paged.seq,
      ok({ value: { items: [{ id: "bravo", name: "Bravo" }], nextCursor: null } }),
    );
    expect(Arr.map(afterPage2.paged.items, (item) => item.id)).toEqual(["bravo", "alpha"]);

    const published = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        const other = ContactId.make("01932f5e-7b6a-7c3d-8e9f-aaaaaaaaaaaa");
        Fake.serverPut(server, other, "Alpha");
        const paged: LocalRemoteService = {
          ...tab.engine.remote,
          list: (workspaceId, collection, query, ifNoneMatch) => {
            if (collection !== "contacts") {
              return tab.engine.remote.list(workspaceId, collection, query, ifNoneMatch);
            }
            const rows = [...server.contacts.values()].sort((a, b) =>
              Str.localeCompare(String(b.body["name"]))(String(a.body["name"])),
            );
            const rawCursor = Reflect.get(query, "cursor");
            const index = Predicate.isString(rawCursor) ? Number(rawCursor) : 0;
            const page = rows.slice(index, index + 1);
            const next = index + 1 < rows.length ? String(index + 1) : null;
            return Effect.succeed({
              _tag: "Fresh" as const,
              body: { items: Arr.map(page, (r) => r.body), nextCursor: next },
              ids: Arr.map(page, (r) => String(r.body["id"])),
              revisions: Arr.map(page, (r) => r.revision),
              tag: `p${index}-${server.feed.length}`,
            });
          },
        };
        const engine = { ...tab.engine, remote: paged };
        const store = LocalEngineTesting.makeStore(engine);
        const storage = yield* tab.engine.persistence.open(SCOPE);
        // Anchor directly without session.sync so no background backfill emits competing Cache notices.
        yield* storage.commitCache(CachePlanner.planCheckpoint("0", null, T0));

        yield* store.write("contacts.create", {
          workspaceId: WS,
          payload: { name: "Bravo", roles: ["customer"], address: {} },
        });
        const events = yield* PubSub.subscribe(engine.changes);
        // Fetching uncached page 2 containing Bravo prunes it from recentCreates and announces Cache.
        yield* store.list({
          workspaceId: WS,
          collection: "contacts",
          query: { cursor: "1" },
          policy: "networkFirst",
        });
        const notices = yield* PubSub.takeAll(events);
        return Arr.filter(
          notices,
          (notice) => notice._tag === "Cache" && Arr.contains(notice.collections ?? [], "contacts"),
        ).length;
      }).pipe(Effect.scoped),
    );

    expect(published).toBe(1);
  });
});
