import { expect, test } from "bun:test";
import { Conflict, NumberingSeriesId, Unavailable } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import {
  ContactSeriesLookup,
  ContactSnapshots,
  ContactSnapshotsLive,
  ContactsRepo,
  ContactsRepoMemory,
  FakeContactSeries,
  makeContacts,
} from "../../../src/modules/contacts";
import { AlertsTestLayer } from "../../../src/modules/notifications";
import { RegistryLookup } from "../../../src/modules/workspaces/registry";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { member, runTest, WORKSPACE_A } from "../../helpers";
import { ACME_ICO, acmeRecord, registry, successOf } from "./harness";

const owner = member("owner");
const ports = Layer.mergeAll(
  ContactsRepoMemory,
  RegistryLookup.layer,
  FakeContactSeries.layer,
  AlertsTestLayer,
);
const run = <A, E>(effect: Effect.Effect<A, E, Effect.Services<typeof makeContacts>>) =>
  runTest(owner, Effect.provide(effect, ports), { registry });

const input = { name: "Acme", ico: ACME_ICO };
const database = Unavailable.make({ dependency: "database" });
const outage = () => Effect.fail(StoreUnavailable.make({}));

test("duplicate IČO is a conflict both before insert and when a concurrent insert wins", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const contacts = yield* makeContacts;
      const repo = yield* ContactsRepo;
      yield* contacts.save(owner, input);
      const checked = yield* makeContacts.pipe(
        Effect.provideService(ContactsRepo, {
          ...repo,
          insert: () => Effect.die("known duplicate reached insert"),
        }),
      );
      // A competing insert can commit after the initial lookup, leaving the unique index to decide.
      const racing = yield* makeContacts.pipe(
        Effect.provideService(ContactsRepo, {
          ...repo,
          findActiveByIco: () => Effect.succeedNone,
        }),
      );
      return [
        yield* Effect.flip(checked.save(owner, input)),
        yield* Effect.flip(racing.save(owner, input)),
      ];
    }),
  );
  for (const error of successOf(exit))
    expect(error).toEqual(Conflict.make({ reason: "duplicate" }));
});

test("fromIco retries a lost insert race and refreshes the winning contact", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const contacts = yield* makeContacts;
      const winner = yield* contacts.save(owner, { ...input, phone: "+420 222" });
      const repo = yield* ContactsRepo;
      // The competing row becomes visible when the unique index rejects the insert.
      const attempted = yield* Ref.make(false);
      const racing = yield* makeContacts.pipe(
        Effect.provideService(ContactsRepo, {
          ...repo,
          findActiveByIco: (...args) =>
            attempted.pipe(
              Ref.get,
              Effect.flatMap((visible) =>
                visible ? repo.findActiveByIco(...args) : Effect.succeedNone,
              ),
            ),
          insert: (row) => attempted.pipe(Ref.set(true), Effect.andThen(repo.insert(row))),
        }),
      );
      const refreshed = yield* racing.fromIco(owner, ACME_ICO, { role: "supplier" });
      const rows = yield* repo.search(WORKSPACE_A, { limit: 2 });
      return { winner, refreshed, rows, attempted: yield* Ref.get(attempted) };
    }),
  );
  const { winner, refreshed, rows, attempted } = successOf(exit);
  expect(attempted).toBe(true);
  expect(refreshed).toMatchObject({
    id: winner.id,
    name: acmeRecord.name,
    revision: 2,
    roles: ["customer", "supplier"],
    phone: "+420 222",
  });
  expect(rows).toHaveLength(1);
  expect(rows).toMatchObject([{ id: winner.id, revision: 2 }]);
});

test("blank registry fields normalize to null and preserve a manually entered DIČ", async () => {
  const sparse = {
    ...acmeRecord,
    dic: "  ",
    legalForm: "",
    address: { ...acmeRecord.address, street: "  ", postalCode: "" },
  };
  const exit = await runTest(
    owner,
    Effect.gen(function* () {
      const contacts = yield* makeContacts;
      yield* contacts.save(owner, { ...input, dic: "CZ27074358" });
      return yield* contacts.fromIco(owner, ACME_ICO);
    }).pipe(Effect.provide(ports)),
    { registry: { [ACME_ICO]: sparse } },
  );
  expect(exit.pipe(successOf)).toMatchObject({
    dic: "CZ27074358",
    legalForm: null,
    address: { street: null, city: "Praha", postalCode: null, country: "CZ" },
  });
});

test("series and duplicate checks fail closed when their repositories are unavailable", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const repo = yield* ContactsRepo;
      const series = yield* makeContacts.pipe(
        Effect.provideService(ContactSeriesLookup, { kindsOf: outage }),
      );
      const duplicates = yield* makeContacts.pipe(
        Effect.provideService(ContactsRepo, { ...repo, findActiveByIco: outage }),
      );
      const invoice = NumberingSeriesId.make("01900000-0000-7000-8000-000000000099");
      const preferred = { defaults: { preferredSeriesByKind: { invoice } } };
      const first = yield* Effect.flip(series.save(owner, { ...input, ...preferred }));
      const second = yield* Effect.flip(duplicates.save(owner, input));
      const remaining = yield* repo.search(WORKSPACE_A, { limit: 1 });
      return { first, second, remaining };
    }),
  );
  const { first, second, remaining } = successOf(exit);
  expect(first).toEqual(database);
  expect(second).toEqual(database);
  expect(remaining).toEqual([]);
});

test("an audit outage rolls back the saved contact", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const store = yield* CoreStore;
      const contacts = yield* makeContacts.pipe(
        Effect.provideService(CoreStore, {
          ...store,
          audit: { ...store.audit, append: outage },
        }),
      );
      const error = yield* Effect.flip(contacts.save(owner, input));
      const page = yield* contacts.search(owner, {});
      return { error, page };
    }),
  );
  const { error, page } = successOf(exit);
  expect(error).toEqual(database);
  expect(page.items).toEqual([]);
});

test("failed refresh, archive and search preserve the original contact and report the outage", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const contacts = yield* makeContacts;
      const original = yield* contacts.save(owner, input);
      const repo = yield* ContactsRepo;
      const attempts = yield* Ref.make(0);
      const failing = yield* makeContacts.pipe(
        Effect.provideService(ContactsRepo, {
          ...repo,
          update: () =>
            attempts.pipe(
              Ref.update((n) => n + 1),
              Effect.andThen(outage()),
            ),
          search: outage,
        }),
      );
      const refresh = yield* Effect.flip(failing.fromIco(owner, ACME_ICO));
      // Only a concurrent change of IČO holder warrants another lookup.
      const refreshAttempts = yield* Ref.get(attempts);
      expect(refreshAttempts).toBe(1);
      const archive = yield* Effect.flip(failing.archive(owner, original.id));
      const search = yield* Effect.flip(failing.search(owner, {}));
      const stored = yield* contacts.get(owner, original.id);
      return { original, stored, refresh, archive, search };
    }),
  );
  const { original, stored, refresh, archive, search } = successOf(exit);
  for (const error of [refresh, archive, search]) expect(error).toEqual(database);
  expect(stored).toEqual(original);
});

test("document snapshot lookup preserves the repository failure", async () => {
  const exit = await run(
    Effect.gen(function* () {
      const contacts = yield* makeContacts;
      const { id } = yield* contacts.save(owner, input);
      const repo = yield* ContactsRepo;
      const snapshots = yield* Effect.provide(ContactSnapshots, ContactSnapshotsLive).pipe(
        Effect.provideService(ContactsRepo, { ...repo, get: outage }),
      );
      return yield* Effect.flip(snapshots.forDocument(WORKSPACE_A, id));
    }),
  );
  const failure = successOf(exit);
  expect(failure).toEqual(StoreUnavailable.make({}));
});
