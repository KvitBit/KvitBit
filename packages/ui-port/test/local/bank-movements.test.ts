import { describe, expect, test } from "bun:test";
import { Api } from "@kvitbit/api-contract";
import {
  BankAccountId,
  BankMovementId,
  CurrencyCode,
  DocumentId,
  ExpenseId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import type * as Schema from "effect/Schema";

import { UiError } from "../../src/api/errors";
import { stringifyJson } from "../../src/json";
import { type LocalRemoteService, onlineClient } from "../../src/local";
import { LocalEngineTesting } from "../../src/testing";
import { run, setup, USER, WS } from "./support";

const ACCOUNT_ID = BankAccountId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e11");
const ACCOUNT_ID_2 = BankAccountId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e12");
const MOVEMENT_ID = BankMovementId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e21");
const MOVEMENT_ID_2 = BankMovementId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e22");
const DOC_1 = DocumentId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e31");
const DOC_2 = DocumentId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e32");
const EXP_1 = ExpenseId.make("01932f5e-7b6a-7c3d-8e9f-0a1b2c3d4e41");

const movementJson = (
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
  counterpartyAccount: "123456/2010",
  counterpartyName: "Acme s.r.o.",
  message: "Faktura 2026-0001",
  status: "unmatched",
  reviewReason: "unmatched",
  linkedCount: 0,
  primaryTargetLabel: null,
  revision: 1,
  createdAt: "2026-12-18T08:00:00Z",
  updatedAt: "2026-12-18T08:00:00Z",
  ...overrides,
});

const movementDetailJson = (
  id: string,
  overrides: Readonly<Record<string, Schema.Json>> = {},
): Readonly<Record<string, Schema.Json>> => ({
  ...movementJson(id, overrides),
  constantSymbol: null,
  specificSymbol: null,
  providerRef: "fio-999",
  ignoreReason: null,
  allocations: [],
  candidates: [],
  possibleDuplicate: null,
});

describe("bankMovements local-first sync and PendingSync guard", () => {
  test("caches bankMovements list & detail offline and projects status/direction/account filters locally", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        const items = [
          movementJson(MOVEMENT_ID, {
            status: "unmatched",
            direction: "in",
            bankAccountId: ACCOUNT_ID,
          }),
          movementJson(MOVEMENT_ID_2, {
            status: "matched",
            direction: "out",
            bankAccountId: ACCOUNT_ID_2,
          }),
        ];
        const detail = movementDetailJson(MOVEMENT_ID);
        let listCalls = 0;
        let getCalls = 0;
        const remote: LocalRemoteService = {
          ...tab.engine.remote,
          list: (workspaceId, collection, query, ifNoneMatch) => {
            if (collection !== "bankMovements")
              return tab.engine.remote.list(workspaceId, collection, query, ifNoneMatch);
            listCalls += 1;
            if (!server.up) return Effect.fail(UiError.offline);
            return Effect.succeed({
              _tag: "Fresh",
              body: { items, nextCursor: null },
              ids: [MOVEMENT_ID, MOVEMENT_ID_2],
              revisions: [1, 1],
              tag: "bm-1",
            });
          },
          get: (workspaceId, collection, id) => {
            if (collection !== "bankMovements")
              return tab.engine.remote.get(workspaceId, collection, id);
            getCalls += 1;
            return Effect.succeed({ _tag: "Found", revision: 1, body: detail });
          },
        };
        const engine = { ...tab.engine, remote };
        const store = LocalEngineTesting.makeStore(engine);
        const session = LocalEngineTesting.makeSession(engine);

        yield* session.sync(WS);
        const firstDetail = yield* store.get({
          workspaceId: WS,
          collection: "bankMovements",
          id: MOVEMENT_ID,
        });

        server.up = false;
        const filtered = yield* store.list({
          workspaceId: WS,
          collection: "bankMovements",
          query: { status: "unmatched", direction: "in", bankAccountId: ACCOUNT_ID },
        });
        const cachedDetail = yield* store.get({
          workspaceId: WS,
          collection: "bankMovements",
          id: MOVEMENT_ID,
        });
        return {
          listCalls,
          getCalls,
          firstSource: firstDetail.source,
          cachedSource: cachedDetail.source,
          cachedId: cachedDetail.value.id,
          filteredSource: filtered.source,
          filteredIds: Arr.map(filtered.value.items, (item) => item.id),
        };
      }),
    );

    expect(result).toEqual({
      listCalls: 1,
      getCalls: 1,
      firstSource: "server",
      cachedSource: "cache",
      cachedId: MOVEMENT_ID,
      filteredSource: "cache",
      filteredIds: [MOVEMENT_ID],
    });
  });

  test("refuses bankMovements.allocate with PendingSync when any target Document or Expense has unsynced edits", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { tab, server } = yield* setup();
        let allocateCalls = 0;
        const http = HttpClient.make((request) => {
          allocateCalls += 1;
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(stringifyJson(movementDetailJson(MOVEMENT_ID, { revision: 2 })), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            ),
          );
        });
        const client = yield* HttpApiClient.make(Api, { baseUrl: "http://fake" }).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
        );
        const remote: LocalRemoteService = {
          ...tab.engine.remote,
          online: (guard, read) => onlineClient(guard)(client, read),
        };
        const engine = { ...tab.engine, remote };
        const store = LocalEngineTesting.makeStore(engine);

        server.up = false;
        yield* store.write("documents.editDraft", {
          workspaceId: WS,
          documentId: DOC_2,
          expectedRevision: 1,
          payload: { note: "pending offline edit" },
        });
        yield* store.write("expenses.edit", {
          workspaceId: WS,
          expenseId: EXP_1,
          expectedRevision: 1,
          payload: { note: "pending expense edit" },
        });

        const money = {
          amount: BigDecimal.fromNumberUnsafe(100),
          currency: CurrencyCode.make("CZK"),
        };
        const headers = { "if-match": '"1"' };

        // Split allocation whose SECOND target (DOC_2) has a pending edit must be refused.
        const docBlocked = yield* Effect.flip(
          store.online((api) =>
            api.bankMovements.allocate({
              params: { workspaceId: WS, movementId: MOVEMENT_ID },
              headers,
              payload: {
                allocations: [
                  { target: { document: DOC_1 }, amount: money },
                  { target: { document: DOC_2 }, amount: money },
                ],
              },
            }),
          ),
        );

        // Allocation targeting an Expense with a pending edit must be refused.
        const expBlocked = yield* Effect.flip(
          store.online((api) =>
            api.bankMovements.allocate({
              params: { workspaceId: WS, movementId: MOVEMENT_ID },
              headers,
              payload: {
                allocations: [{ target: { expense: EXP_1 }, amount: money }],
              },
            }),
          ),
        );

        // Allocation targeting an unedited Document (DOC_1) succeeds.
        const allowed = yield* store.online((api) =>
          api.bankMovements.allocate({
            params: { workspaceId: WS, movementId: MOVEMENT_ID },
            headers,
            payload: {
              allocations: [{ target: { document: DOC_1 }, amount: money }],
            },
          }),
        );

        return {
          docBlockedTag: docBlocked._tag,
          expBlockedTag: expBlocked._tag,
          allowedRevision: allowed.revision,
          allocateCalls,
          user: USER,
        };
      }),
    );

    expect(result).toEqual({
      docBlockedTag: "PendingSync",
      expBlockedTag: "PendingSync",
      allowedRevision: 2,
      allocateCalls: 1,
      user: USER,
    });
  });
});
