import { expect, test } from "bun:test";
import { Api, entityTag } from "@kvitbit/api-contract";
import { DocumentId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Ref from "effect/Ref";
import * as Str from "effect/String";
import { stringifyJson } from "../../src/json";
import { onlineClient } from "../../src/local";
import { guardConfirmation } from "../../src/local/engine/confirmation";
import { Fake, run, setup, USER, WS, WS2 } from "./support";

const target = { workspaceId: WS, documentId: DocumentId.make(WS2) };
const draft = { amount: "12,3", paidOn: "2026-12-", method: "cash", revision: 2 } as const;
const save = { ...target, action: "save", draft } as const;
const read = { ...target, action: "read" } as const;

test("offline fields survive restart without notes, credentials, outbox or reconnect effects", () =>
  run(
    Effect.gen(function* () {
      const { tab, origin, server, clock } = yield* setup();
      server.up = false;
      yield* Ref.set(origin.online, false);
      const extended = { ...draft, note: "omit", headers: { authorization: "omit" } };
      const saved = yield* tab.store.paymentDraft({ ...save, draft: extended });
      expect(saved).toEqual(draft);
      const invalid = yield* Effect.isFailure(
        tab.store.paymentDraft({ ...save, draft: { ...draft, amount: "private" } }),
      );
      expect(invalid).toBe(true);
      const next = yield* Fake.openTab(origin, server, clock);
      yield* next.session.activate(USER);
      const restored = yield* next.store.paymentDraft(read);
      expect(restored).toEqual(draft);
      const otherWorkspace = yield* next.store.paymentDraft({ ...read, workspaceId: WS2 });
      expect(otherWorkspace).toBeNull();
      const otherDocument = yield* next.store.paymentDraft({
        ...read,
        documentId: DocumentId.make(WS),
      });
      expect(otherDocument).toBeNull();
      server.up = true;
      yield* Ref.set(origin.online, true);
      yield* next.session.sync(WS);
      expect(server.sent).toEqual([]);
      const queued = yield* next.store.outbox({ _tag: "Workspace", workspaceId: WS });
      expect(queued).toEqual([]);
      const synced = yield* next.store.paymentDraft(read);
      expect(synced).toEqual(draft);
      yield* next.store.paymentDraft({ ...target, action: "clear" });
      const cleared = yield* next.store.paymentDraft(read);
      expect(cleared).toBeNull();
    }),
  ));

test("loss, shared devices, sign-out and user switches erase or refuse drafts", () =>
  run(
    Effect.gen(function* () {
      const {
        tab: { store, session },
      } = yield* setup();
      yield* store.paymentDraft(save);
      yield* session.onSessionLost;
      const paused = yield* store.paymentDraft(save);
      expect(paused).toBeNull();
      yield* session.activate(USER);
      const afterLoss = yield* store.paymentDraft(read);
      expect(afterLoss).toBeNull();
      yield* store.paymentDraft(save);
      yield* session.activate(USER, { ephemeral: true });
      const shared = yield* store.paymentDraft(save);
      expect(shared).toBeNull();
      yield* session.activate(USER);
      const afterShared = yield* store.paymentDraft(read);
      expect(afterShared).toBeNull();
      yield* store.paymentDraft(save);
      yield* session.signOut("discardUnsynced");
      yield* session.activate(USER);
      const signedOut = yield* store.paymentDraft(read);
      expect(signedOut).toBeNull();
      yield* store.paymentDraft(save);
      yield* session.activate("other");
      const switched = yield* store.paymentDraft(read);
      expect(switched).toBeNull();
    }),
  ));

const payment = {
  group: "payments",
  endpoint: "record",
  method: "POST",
  request: {
    params: { workspaceId: WS },
    headers: { "if-match": entityTag(2) },
    payload: { target: { document: target.documentId } },
  },
};
const membership = {
  id: WS,
  slug: "example",
  name: "Example",
  role: "owner",
  memberCount: 1,
  taxRegime: "non_vat_payer",
  closed: false,
};

test("explicit confirmation requires current membership, revision and drained dependencies", () =>
  run(
    Effect.gen(function* () {
      const { tab, server, origin } = yield* setup();
      const memberships = [membership];
      const livePayments = [{ id: "p-1" }];
      const http = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              stringifyJson(Str.endsWith("/payments")(request.url) ? livePayments : memberships),
              {
                headers: { "content-type": "application/json" },
              },
            ),
          ),
        ),
      );
      const client = yield* HttpApiClient.make(Api, { baseUrl: "http://fake" }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      const engine = {
        ...tab.engine,
        remote: {
          ...tab.engine.remote,
          online: (guard: Parameters<typeof onlineClient>[0]) => onlineClient(guard)(client),
        },
      };
      const confirm = guardConfirmation(engine, payment);
      const row = { revision: 2, body: { contact: { contactId: "c-9" }, related: [] } };
      server.contacts.set(target.documentId, row);
      server.up = false;
      const offline = yield* Effect.flip(confirm);
      expect(offline).toMatchObject({ _tag: "Offline" });
      server.up = true;
      yield* confirm;
      server.contacts.set(target.documentId, { ...row, revision: 3 });
      const changed = yield* Effect.flip(confirm);
      expect(changed).toMatchObject({
        _tag: "PreconditionFailed",
        currentRevision: 3,
      });
      yield* guardConfirmation(engine, {
        ...payment,
        request: {
          ...payment.request,
          headers: { ...payment.request.headers, "idempotency-key": "original" },
        },
      });
      server.contacts.set(target.documentId, row);
      Fake.serverPut(server, "c-9", "Old");
      server.up = false;
      yield* Ref.set(origin.online, false);
      yield* tab.store.write("contacts.update", {
        workspaceId: WS,
        contactId: "c-9",
        expectedRevision: 1,
        payload: { name: "Pending" },
      });
      server.up = true;
      const pending = yield* Effect.flip(confirm);
      expect(pending).toMatchObject({ _tag: "PendingSync" });
      const remove = (document: string) =>
        guardConfirmation(engine, {
          group: "payments",
          endpoint: "remove",
          method: "POST",
          request: {
            params: { workspaceId: WS, paymentId: "p-1" },
            parent: { documentId: document },
            payload: { reason: "error" },
          },
        });
      const blockedRemoval = yield* Effect.flip(remove(target.documentId));
      expect(blockedRemoval).toMatchObject({ _tag: "PendingSync" });
      server.contacts.set(WS, { revision: 1, body: { contact: null, related: [] } });
      yield* remove(WS);
      const expenseRemoval = guardConfirmation(engine, {
        group: "payments",
        endpoint: "remove",
        method: "POST",
        request: {
          params: { workspaceId: WS, paymentId: "p-1" },
          parent: { expenseId: WS2 },
          payload: { reason: "error" },
        },
      });
      yield* expenseRemoval;
      server.up = false;
      const edit = yield* tab.store.write("expenses.edit", {
        workspaceId: WS,
        expenseId: WS2,
        expectedRevision: 1,
        payload: { note: "Pending" },
      });
      expect(edit._tag).toBe("Queued");
      server.up = true;
      const blockedExpense = yield* Effect.flip(expenseRemoval);
      expect(blockedExpense).toMatchObject({ _tag: "PendingSync" });
      const blockedPayment = yield* Effect.flip(
        guardConfirmation(engine, {
          ...payment,
          request: { ...payment.request, payload: { target: { expense: WS2 } } },
        }),
      );
      expect(blockedPayment).toMatchObject({ _tag: "PendingSync" });
      livePayments.length = 0;
      const missingExpensePayment = yield* Effect.flip(
        guardConfirmation(engine, {
          group: "payments",
          endpoint: "remove",
          method: "POST",
          request: {
            params: { workspaceId: WS, paymentId: "p-1" },
            parent: { expenseId: WS },
            payload: { reason: "error" },
          },
        }),
      );
      expect(missingExpensePayment).toMatchObject({ _tag: "NotFound", entity: "Payment" });
      const mismatched = yield* Effect.flip(remove(WS));
      expect(mismatched).toMatchObject({ _tag: "NotFound", entity: "Payment" });
      yield* tab.store.paymentDraft(save);
      memberships.length = 0;
      const denied = yield* Effect.flip(confirm);
      expect(denied).toMatchObject({ _tag: "NotFound" });
      const revoked = yield* tab.store.paymentDraft(read);
      expect(revoked).toBeNull();
    }),
  ));

test("opening during activation waits for the saved amount", () =>
  run(
    Effect.gen(function* () {
      const { tab } = yield* setup();
      yield* tab.store.paymentDraft(save);
      const opening = yield* tab.engine.activation.withPermits(1)(
        Effect.gen(function* () {
          yield* Ref.set(tab.engine.paused, true);
          const reading = yield* Effect.forkChild(tab.store.paymentDraft(read), {
            startImmediately: true,
          });
          yield* Ref.set(tab.engine.paused, false);
          return reading;
        }),
      );
      const restored = yield* Fiber.join(opening);
      expect(restored).toEqual(draft);
    }),
  ));
