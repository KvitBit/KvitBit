import { describe, expect, test } from "bun:test";
import type { Caller, CoreError } from "@kvitbit/domain/contract";
import {
  Conflict,
  ContactId,
  Contacts,
  Forbidden,
  NotFound,
  RequestKey,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as EffectRecord from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import type { RemoteCard } from "../../../src/modules/addressBooks";
import {
  AddressBookAnchorsLive,
  AddressBookHealthRepo,
  AddressBookHealthRepoLive,
  AddressBookProbeJobsMemory,
  AddressBooks,
  AddressBooksLive,
  AddressBooksRepo,
  AddressBooksRepoMemory,
  ContactsBackendRepo,
  ContactsBackendRepoMemory,
  FakeRemoteBook,
  FakeRemoteBookLayer,
  makeAddressBooks,
  RemoteAddressBook,
  RemoteRefused,
  RemoteUnavailable,
  SecretBox,
  SecretBoxError,
  SecretBoxTest,
} from "../../../src/modules/addressBooks";
import { ContactsRepo, ContactsTestLayer } from "../../../src/modules/contacts";
import { AlertsTestLayer } from "../../../src/modules/notifications";
import { RecurringRepoMemory } from "../../../src/modules/recurring/repo";
import { RecurringWakeupsMemory } from "../../../src/modules/recurring/wakeups";
import { StoreUnavailable } from "../../../src/store/CoreStore";
import { MemoryTables } from "../../../src/store/tables";
import { member, runTest, WORKSPACE_A, WORKSPACE_B } from "../../helpers";
import { ACME_ICO, failureOf, registry, successOf } from "../contacts/harness";

const owner = member("owner");
const plain = member("member");
const admin = member("admin");

const card = (uid: string, overrides: Partial<RemoteCard> = {}): RemoteCard => ({
  uid,
  uidSynthetic: false,
  href: `/book/${uid}.vcf`,
  etag: `"${uid}-1"`,
  fn: `Person ${uid}`,
  org: `Org ${uid}`,
  emails: [`${uid}@example.cz`],
  phone: "+420 111 222 333",
  note: null,
  address: { street: "Main 1", city: "Praha", postalCode: "11000", country: "CZ" },
  ico: null,
  dic: null,
  ...overrides,
});

/** The fake remote book: cards by uid, and the calls it served. */
const makeRemote = () => {
  const cards = new Map<string, RemoteCard>();
  const basic: Array<string | null> = [];
  // Holds "down" while the fake server is unreachable.
  const outage = new Set<string>();
  const calls = { list: 0, fetch: 0, basic, outage };
  const layer = Layer.succeed(RemoteAddressBook, {
    probe: () => Effect.void,
    list: (_w, _b, book) =>
      Effect.sync(() => {
        calls.list += 1;
        calls.basic.push(book.basic === null ? null : Redacted.value(book.basic.password));
        return [...cards.values()];
      }),
    fetchCard: (_book, ref) =>
      calls.outage.has("down")
        ? Effect.fail(RemoteUnavailable.make({ reason: "server", detail: "503" }))
        : Effect.sync(() => {
            calls.fetch += 1;
            const found = cards.get(ref.uid);
            if (found === undefined) return { _tag: "Missing" } as const;
            if (ref.etag !== null && found.etag === ref.etag)
              return { _tag: "NotModified" } as const;
            return { _tag: "Fresh", card: found } as const;
          }),
  });
  return { cards, calls, layer };
};

const sealedBox = Layer.succeed(SecretBox, {
  seal: (aad, plaintext) =>
    Effect.succeed(
      `sealed:${aad.workspaceId}|${aad.bookId}:${btoa(plaintext.pipe(Redacted.value))}`,
    ),
  open: (aad, envelope) => {
    const prefix = `sealed:${aad.workspaceId}|${aad.bookId}:`;
    return EffectString.startsWith(prefix)(envelope)
      ? Effect.succeed(Redacted.make(atob(EffectString.slice(prefix.length)(envelope))))
      : Effect.die("wrong AAD");
  },
});

const setup = () => {
  const remote = makeRemote();
  const repos = Layer.mergeAll(AddressBooksRepoMemory, ContactsBackendRepoMemory);
  const layer = AddressBooksLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        AddressBookHealthRepoLive,
        AddressBookAnchorsLive,
        AddressBookProbeJobsMemory,
        AlertsTestLayer,
        RecurringRepoMemory,
        RecurringWakeupsMemory,
      ),
    ),
    Layer.provideMerge(repos),
    Layer.provideMerge(Layer.merge(remote.layer, sealedBox)),
    Layer.provideMerge(ContactsTestLayer),
  );
  const run = <A, E>(
    caller: Caller,
    effect: Effect.Effect<A, E, Layer.Success<typeof layer> | Layer.Services<typeof layer>>,
  ) => runTest(caller, Effect.provide(effect, layer), { registry });
  return { remote, run };
};

type Ctx = ReturnType<typeof setup>;

const createBook = Effect.flatMap(AddressBooks, (books) =>
  books.create(owner, {
    name: "Team book",
    kind: "carddav",
    url: "https://dav.example.cz/books/team/",
    credentials: { username: "alice", password: "s3cret-pass" },
  }),
);

describe("AddressBooks manage", () => {
  test("credentials are sealed with the book's AAD and never returned", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const view = yield* createBook;
        const row = yield* AddressBooksRepo.use((r) => r.get(WORKSPACE_A, view.id));
        const listed = yield* AddressBooks.use((b) => b.list(owner));
        const browsed = yield* AddressBooks.use((b) => b.browse(owner, view.id, {}));
        return { view, row, listed, browsed };
      }),
    );
    const { view, row, listed } = successOf(exit);
    expect(view.hasCredentials).toBe(true);
    // The view schema has no credential field at all.
    expect(EffectArray.sort(EffectRecord.keys(view), Order.String)).toEqual([
      "hasCredentials",
      "health",
      "id",
      "kind",
      "lastProbeAt",
      "name",
      "revision",
      "unstableSince",
      "url",
    ]);
    expect(listed).toEqual([view]);
    expect(row.authCiphertext).toStartWith(`sealed:${WORKSPACE_A}|${view.id}:`);
    // The opened password reached the remote only as Redacted.
    expect(ctx.remote.calls.basic).toEqual(["s3cret-pass"]);
  });

  test("management and contact reads enforce their distinct permissions", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const book = yield* createBook;
        const scoped = member("owner", { scopes: ["documents:read"] });
        return [
          yield* Effect.flip(books.get(plain, book.id)),
          yield* Effect.flip(
            books.update(plain, book.id, { expectedRevision: book.revision, name: "Other" }),
          ),
          yield* Effect.flip(books.remove(plain, book.id, book.revision)),
          yield* Effect.flip(books.browse(scoped, book.id, {})),
          yield* Effect.flip(books.getBackend(scoped)),
        ];
      }),
    );
    const errors = successOf(exit);
    expect(errors).toEqual([
      Forbidden.make({ action: "workspace.settings" }),
      Forbidden.make({ action: "workspace.settings" }),
      Forbidden.make({ action: "workspace.settings" }),
      Forbidden.make({ action: "contact.read" }),
      Forbidden.make({ action: "contact.read" }),
    ]);
  });

  test("malformed ids never reach storage and incomplete creates are invalid", async () => {
    const exit = await setup().run(
      owner,
      Effect.gen(function* () {
        const repo = yield* AddressBooksRepo;
        const books = yield* makeAddressBooks.pipe(
          Effect.provideService(AddressBooksRepo, {
            ...repo,
            get: () => Effect.fail(StoreUnavailable.make({})),
          }),
        );
        const missing = yield* Effect.flip(books.get(owner, "bad-id"));
        const incomplete = yield* Effect.flip(
          books.create(owner, { kind: "carddav", url: "https://dav.example.cz/" }),
        );
        return { missing, incomplete };
      }),
    );
    const { missing, incomplete } = successOf(exit);
    expect(missing).toEqual(NotFound.make({ entity: "Workspace", id: "bad-id" }));
    expect(incomplete._tag).toBe("Invalid");
  });

  test("a failed backend insert leaves the workspace on its builtin default", async () => {
    const exit = await setup().run(
      owner,
      Effect.gen(function* () {
        const book = yield* createBook;
        const tables = yield* MemoryTables;
        const failing = Layer.succeed(MemoryTables, {
          collection: (def) => ({
            ...tables.collection(def),
            insert: () => Effect.fail(StoreUnavailable.make({})),
          }),
        });
        const books = yield* makeAddressBooks.pipe(
          Effect.provide(ContactsBackendRepoMemory.pipe(Layer.provide(failing), Layer.fresh)),
        );
        const change = yield* Effect.flip(
          books.setBackend(owner, { backend: "byo", addressBookId: book.id }),
        );
        return { change, current: yield* books.getBackend(owner) };
      }),
    );
    expect(exit.pipe(successOf)).toEqual({
      change: Unavailable.make({ dependency: "database" }),
      current: { backend: "builtin" },
    });
  });

  test("stale writes, invalid changes and reads after deletion return typed failures", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const book = yield* createBook;
        const { id, revision } = book;
        const renamed = yield* books.update(owner, id, {
          expectedRevision: revision,
          name: "Office",
        });
        const stale = Conflict.make({
          reason: "revision_changed",
          currentRevision: renamed.revision,
        });
        const update = yield* Effect.flip(
          books.update(owner, id, { expectedRevision: revision, name: "Retry" }),
        );
        const remove = yield* Effect.flip(books.remove(owner, id, revision));
        expect(update).toEqual(stale);
        expect(remove).toEqual(stale);
        const invalid = yield* Effect.flip(
          books.update(owner, id, { expectedRevision: renamed.revision, name: "" }),
        );
        expect(invalid).toMatchObject({ _tag: "Invalid", issues: [{ path: ["name"] }] });
        const extra = { backend: "builtin", addressBookId: id } as const;
        const backend = yield* Effect.flip(books.setBackend(owner, extra));
        expect(backend).toMatchObject({ _tag: "Invalid" });
        const limit = yield* Effect.flip(books.browse(owner, id, { limit: 0 }));
        expect(limit).toMatchObject({ _tag: "Invalid", issues: [{ path: ["limit"] }] });
        yield* books.remove(owner, id, renamed.revision);
        return [
          yield* Effect.flip(
            books.update(owner, id, { expectedRevision: renamed.revision, name: "Gone" }),
          ),
          yield* Effect.flip(books.remove(owner, id, renamed.revision)),
          yield* Effect.flip(books.browse(owner, id, {})),
        ];
      }),
    );
    for (const error of successOf(exit)) expect(error).toBeInstanceOf(NotFound);
  });

  test("database failures cannot return empty books or acknowledge changes", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const book = yield* createBook;
        const repo = yield* AddressBooksRepo;
        const fail = () => Effect.fail(StoreUnavailable.make({}));
        const books = yield* makeAddressBooks.pipe(
          Effect.provideService(AddressBooksRepo, {
            ...repo,
            get: fail,
            list: fail,
            insert: fail,
            getForUpdate: fail,
          }),
          Effect.provideService(ContactsBackendRepo, { get: fail, set: fail }),
        );
        return [
          yield* Effect.flip(books.list(owner)),
          yield* Effect.flip(books.get(owner, book.id)),
          yield* Effect.flip(books.browse(owner, book.id, {})),
          yield* Effect.flip(
            books.create(owner, {
              name: "Another",
              kind: "carddav",
              url: "https://dav.example.cz/b/",
            }),
          ),
          yield* Effect.flip(
            books.update(owner, book.id, { expectedRevision: book.revision, name: "New" }),
          ),
          yield* Effect.flip(books.remove(owner, book.id, book.revision)),
          yield* Effect.flip(books.getBackend(owner)),
          yield* Effect.flip(books.setBackend(owner, { backend: "builtin" })),
        ];
      }),
    );
    for (const error of successOf(exit))
      expect(error).toEqual(Unavailable.make({ dependency: "database" }));
  });

  test("credential failures prevent creation, updates and remote reads", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const book = yield* createBook;
        const fail = () => Effect.fail(SecretBoxError.make({ reason: "no_key" }));
        const books = yield* makeAddressBooks.pipe(
          Effect.provideService(SecretBox, { seal: fail, open: fail }),
        );
        const credentials = { username: "test", password: "example" };
        return [
          yield* Effect.flip(
            books.create(owner, { name: "Other", kind: "carddav", url: book.url, credentials }),
          ),
          yield* Effect.flip(
            books.update(owner, book.id, { expectedRevision: book.revision, credentials }),
          ),
          yield* Effect.flip(books.browse(owner, book.id, {})),
        ];
      }),
    );
    for (const error of successOf(exit))
      expect(error).toEqual(Unavailable.make({ dependency: "address_book" }));
    expect(ctx.remote.calls.list).toBe(0);
  });

  test("only owners and admins manage books and switch the backend", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      plain,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const create = yield* Effect.flip(
          books.create(plain, { name: "x", kind: "carddav", url: "https://x.example.cz/" }),
        );
        const list = yield* Effect.flip(books.list(plain));
        return { create, list };
      }),
    );
    const { create, list } = successOf(exit);
    for (const error of [create, list]) {
      expect(error).toMatchObject({ _tag: "Forbidden", action: "workspace.settings" });
    }
  });

  test("only the owner switches the backend; a token needs contacts:write", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const toBuiltin = { backend: "builtin" } as const;
        const readOnly = member("owner", { scopes: ["contacts:read", "workspace:write"] });
        const denied = yield* Effect.forEach(
          [plain, admin, readOnly],
          (caller) => Effect.flip(books.setBackend(caller, toBuiltin)),
          { concurrency: 1 },
        );
        const scoped = member("owner", { scopes: ["contacts:read", "contacts:write"] });
        const allowed = yield* books.setBackend(scoped, toBuiltin);
        return { denied, allowed, current: yield* books.getBackend(owner) };
      }),
    );
    const { denied, allowed, current } = successOf(exit);
    for (const error of denied) {
      expect(error).toMatchObject({ _tag: "Forbidden", action: "contact.setBackend" });
    }
    expect(allowed).toEqual({ backend: "builtin" });
    expect(current).toEqual({ backend: "builtin" });
  });

  test("repeating a switch is a no-op, and a failed switch changes nothing", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const view = yield* createBook;
        const target = { backend: "byo" as const, addressBookId: view.id };
        yield* books.setBackend(owner, target);
        const again = yield* books.setBackend(owner, target);
        const failed = yield* Effect.flip(
          books.setBackend(owner, { backend: "byo", addressBookId: "nope" }),
        );
        return { again, failed, current: yield* books.getBackend(owner) };
      }),
    );
    const { again, failed, current } = successOf(exit);
    expect(failed).toMatchObject({ _tag: "NotFound" });
    expect(again).toEqual(current);
    expect(current).toMatchObject({ backend: "byo" });
  });

  test("switches the backend to an existing book only", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const view = yield* createBook;
        const missing = yield* Effect.flip(
          books.setBackend(owner, { backend: "byo", addressBookId: "nope" }),
        );
        yield* books.setBackend(owner, { backend: "byo", addressBookId: view.id });
        const current = yield* books.getBackend(owner);
        const removal = yield* Effect.flip(books.remove(owner, view.id, view.revision));
        return { missing, current, removal };
      }),
    );
    const { missing, current, removal } = successOf(exit);
    expect(missing).toMatchObject({ _tag: "NotFound" });
    expect(current).toMatchObject({ backend: "byo" });
    expect(removal).toMatchObject({ _tag: "Invalid" });
  });
});

describe("AddressBooks browse and adopt", () => {
  test("a competing adoption supplies the winning anchor after the unique index rejects insert", async () => {
    const ctx = setup();
    ctx.remote.cards.set("u1", card("u1"));
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const book = yield* createBook;
        const winner = yield* AddressBooks.use((b) => b.adopt(owner, book.id, { uid: "u1" }));
        const repo = yield* ContactsRepo;
        // Hide the competing row until insert encounters its real remote UID constraint.
        const attempted = yield* Ref.make(false);
        const racing = yield* makeAddressBooks.pipe(
          Effect.provideService(ContactsRepo, {
            ...repo,
            findByRemoteUid: (...args) =>
              attempted.pipe(
                Ref.get,
                Effect.flatMap((visible) =>
                  visible ? repo.findByRemoteUid(...args) : Effect.succeedNone,
                ),
              ),
            insert: (row) => attempted.pipe(Ref.set(true), Effect.andThen(repo.insert(row))),
          }),
        );
        const result = yield* racing.adopt(owner, book.id, { uid: "u1" });
        return {
          winner,
          result,
          attempted: yield* Ref.get(attempted),
          rows: yield* repo.search(WORKSPACE_A, { limit: 10 }),
        };
      }),
    );
    const { winner, result, attempted, rows } = successOf(exit);
    expect(attempted).toBe(true);
    expect(result).toEqual(winner);
    expect(EffectArray.map(rows, (row) => row.id)).toEqual([winner.id]);
  });

  test("the shared book fixture supports filtered adoption, conditional refresh and removal", async () => {
    const exit = await setup().run(
      owner,
      Effect.gen(function* () {
        const remote = yield* FakeRemoteBook;
        const books = yield* makeAddressBooks;
        const book = yield* createBook.pipe(Effect.provideService(AddressBooks, books));
        yield* remote.put(card("u1", { org: "  ", fn: " Alice ", phone: "  ", note: " desk " }));
        yield* remote.put(card("u2"));
        const matches = yield* books.browse(owner, book.id, { text: "ALICE" });
        const first = yield* books.adopt(owner, book.id, { uid: "u1" });
        const unchanged = yield* books.refresh(owner, first.id);
        yield* remote.remove("u1");
        const removed = yield* books.refresh(owner, first.id);
        return { matches, first, unchanged, removed };
      }).pipe(Effect.provide(Layer.merge(FakeRemoteBookLayer, SecretBoxTest))),
    );
    const { matches, first, unchanged, removed } = successOf(exit);
    expect(EffectArray.map(matches.items, (item) => item.uid)).toEqual(["u1"]);
    expect(first).toMatchObject({ name: "Alice", phone: null, note: "desk" });
    expect(unchanged.outcome).toBe("not_modified");
    expect(removed.outcome).toBe("missing");
  });

  test("the shared secret box rejects envelopes moved between books or workspaces", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const box = yield* SecretBox;
        const aad = { workspaceId: WORKSPACE_A, bookId: "team" };
        const envelope = yield* box.seal(aad, Redacted.make("example"));
        return [
          yield* Effect.flip(box.open({ ...aad, bookId: "other" }, envelope)),
          yield* Effect.flip(box.open({ ...aad, workspaceId: WORKSPACE_B }, envelope)),
        ];
      }).pipe(Effect.provide(SecretBoxTest)),
    );
    for (const error of result)
      expect(error).toEqual(SecretBoxError.make({ reason: "auth_failed" }));
  });

  test("browse creates no rows; adopt is idempotent per card and per request key", async () => {
    const ctx = setup();
    ctx.remote.cards.set("u1", card("u1"));
    ctx.remote.cards.set("u2", card("u2"));
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const book = yield* createBook;
        const before = yield* books.browse(owner, book.id, { text: "org" });
        const rowsAfterBrowse = yield* ContactsRepo.use((r) =>
          r.search(WORKSPACE_A, { limit: 10 }),
        );
        const key = RequestKey.make("adopt-u1");
        const first = yield* books.adopt(owner, book.id, { uid: "u1" }, { requestKey: key });
        const replay = yield* books.adopt(owner, book.id, { uid: "u1" }, { requestKey: key });
        const again = yield* books.adopt(owner, book.id, { uid: "u1" });
        const after = yield* books.browse(owner, book.id, {});
        const rows = yield* ContactsRepo.use((r) => r.search(WORKSPACE_A, { limit: 10 }));
        return { before, rowsAfterBrowse, first, replay, again, after, rows };
      }),
    );
    const { before, rowsAfterBrowse, first, replay, again, after, rows } = successOf(exit);
    expect(EffectArray.map(before.items, (c) => c.contactId)).toEqual([null, null]);
    expect(rowsAfterBrowse).toEqual([]);
    expect(first.name).toBe("Org u1");
    expect(first.remote).toMatchObject({ uid: "u1", missingAt: null });
    expect(replay.id).toBe(first.id);
    expect(again.id).toBe(first.id);
    expect(EffectArray.map(rows, (r) => r.id)).toEqual([first.id]);
    expect(EffectArray.map(after.items, (c) => [c.uid, c.contactId])).toEqual([
      ["u1", first.id],
      ["u2", null],
    ]);
  });

  test("adopting a card whose IČO an active Contact holds is Conflict{duplicate}", async () => {
    const ctx = setup();
    ctx.remote.cards.set("u1", card("u1", { ico: ACME_ICO }));
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        yield* Contacts.use((c) => c.save(owner, { name: "Acme", ico: ACME_ICO }));
        const book = yield* createBook;
        return yield* AddressBooks.use((b) => b.adopt(owner, book.id, { uid: "u1" }));
      }),
    );
    expect(exit.pipe(failureOf)).toMatchObject({ _tag: "Conflict", reason: "duplicate" });
  });

  test("an unknown card is NotFound and creates nothing", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const book = yield* createBook;
        return yield* AddressBooks.use((b) => b.adopt(owner, book.id, { uid: "ghost" }));
      }),
    );
    expect(exit.pipe(failureOf)).toMatchObject({ _tag: "NotFound" });
  });
});

const adopted = (ctx: Ctx) =>
  Effect.gen(function* () {
    ctx.remote.cards.set("u1", card("u1"));
    const book = yield* createBook;
    return yield* AddressBooks.use((b) => b.adopt(owner, book.id, { uid: "u1" }));
  });

describe("Contacts.save on a BYO anchor", () => {
  test("rejects particulars, accepts billing fields under CAS", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const anchor = yield* adopted(ctx);
        const contacts = yield* Contacts;
        const name = yield* Effect.flip(
          contacts.save(owner, { id: anchor.id, expectedRevision: anchor.revision, name: "New" }),
        );
        const sameName = yield* contacts.save(owner, {
          id: anchor.id,
          expectedRevision: anchor.revision,
          name: anchor.name,
          billingEmails: ["billing@acme.cz"],
        });
        return { name, sameName, anchor };
      }),
    );
    const { name, sameName, anchor } = successOf(exit);
    expect(name).toMatchObject({
      _tag: "Invalid",
      issues: [{ params: { reason: "particulars_read_only" } }],
    });
    expect(sameName).toMatchObject({ billingEmails: ["billing@acme.cz"] });
    expect(sameName.revision).toBe(anchor.revision + 1);
  });
});

describe("AddressBooks.refresh", () => {
  test("refused remote reads fail adoption and refresh, and outages fail adoption", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const anchor = yield* adopted(ctx);
        const book = yield* createBook;
        const remote = yield* RemoteAddressBook;
        const refused = yield* makeAddressBooks.pipe(
          Effect.provideService(RemoteAddressBook, {
            ...remote,
            fetchCard: () => Effect.fail(RemoteRefused.make({ detail: "refused" })),
          }),
        );
        const adoption = yield* Effect.flip(refused.adopt(owner, book.id, { uid: "u1" }));
        const refresh = yield* Effect.flip(refused.refresh(owner, anchor.id));
        ctx.remote.calls.outage.add("down");
        const books = yield* AddressBooks;
        const outage = yield* Effect.flip(books.adopt(owner, book.id, { uid: "u1" }));
        return { adoption, refresh, outage };
      }),
    );
    const { adoption, refresh, outage } = successOf(exit);
    for (const error of [adoption, refresh]) {
      expect(error).toMatchObject({
        _tag: "Invalid",
        issues: [{ path: ["url"], params: { reason: "url_refused" } }],
      });
    }
    expect(outage).toEqual(Unavailable.make({ dependency: "address_book" }));
  });

  test("refresh reports a missing book or outage while recording health", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const anchor = yield* adopted(ctx);
        const health = yield* AddressBookHealthRepo;
        const missing = NotFound.make({ entity: "Workspace", id: WORKSPACE_A });
        for (const error of [missing, StoreUnavailable.make({})]) {
          const books = yield* makeAddressBooks.pipe(
            Effect.provideService(AddressBookHealthRepo, {
              ...health,
              get: () => Effect.fail(error),
            }),
          );
          const failure = yield* Effect.flip(books.refresh(owner, anchor.id));
          expect(failure).toEqual(
            error._tag === "NotFound" ? missing : Unavailable.make({ dependency: "database" }),
          );
        }
      }),
    );
    successOf(exit);
  });

  test("a different UID at the same href cannot replace an adopted contact", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const anchor = yield* adopted(ctx);
        ctx.remote.cards.set("u1", card("other", { href: "/book/u1.vcf" }));
        return yield* AddressBooks.use((books) => books.refresh(owner, anchor.id));
      }),
    );
    const result = successOf(exit);
    expect(result.outcome).toBe("missing");
    expect(result.contact).toMatchObject({ name: "Org u1", remote: { uid: "u1" } });
    expect(result.contact.remote?.missingAt).not.toBeNull();
  });

  test("304, 200 and 404 never bump the revision", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const anchor = yield* adopted(ctx);
        const notModified = yield* books.refresh(owner, anchor.id);
        ctx.remote.cards.set("u1", card("u1", { org: "Renamed Org", etag: '"u1-2"' }));
        const updated = yield* books.refresh(owner, anchor.id);
        // A save at the pre-refresh revision still passes its CAS.
        const saved = yield* Contacts.use((c) =>
          c.save(owner, { id: anchor.id, expectedRevision: anchor.revision, roles: ["supplier"] }),
        );
        ctx.remote.cards.delete("u1");
        const missing = yield* books.refresh(owner, anchor.id);
        return { anchor, notModified, updated, saved, missing };
      }),
    );
    const { anchor, notModified, updated, saved, missing } = successOf(exit);
    expect(notModified.outcome).toBe("not_modified");
    expect(notModified.contact.revision).toBe(anchor.revision);
    expect(updated.outcome).toBe("updated");
    expect(updated.contact.name).toBe("Renamed Org");
    expect(updated.contact.revision).toBe(anchor.revision);
    expect(saved.revision).toBe(anchor.revision + 1);
    expect(missing.outcome).toBe("missing");
    expect(missing.contact.revision).toBe(saved.revision);
    expect(missing.contact.remote?.missingAt).not.toBeNull();
  });

  test("refresh outcomes drive the server health machine", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const health = yield* AddressBookHealthRepo;
        const anchor = yield* adopted(ctx);
        const bookId = anchor.remote?.bookId ?? "";
        ctx.remote.calls.outage.add("down");
        const failed = yield* Effect.flip(books.refresh(owner, anchor.id));
        const unstable = yield* health.get(WORKSPACE_A, bookId);
        ctx.remote.calls.outage.delete("down");
        yield* books.refresh(owner, anchor.id);
        const healed = yield* health.get(WORKSPACE_A, bookId);
        return { failed, unstable, healed };
      }),
    );
    const { failed, unstable, healed } = successOf(exit);
    expect(failed._tag).toBe("Unavailable");
    expect(unstable.health).toBe("unstable");
    expect(unstable.outageId).not.toBeNull();
    const since = Date.parse(unstable.unstableSince ?? "");
    expect(Date.parse(unstable.nextProbeAt ?? "") - since).toBe(60 * 60 * 1000);
    expect(healed.health).toBe("healthy");
    expect(healed.outageId).toBeNull();
  });

  test("a built-in Contact cannot be refreshed", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const contact = yield* Contacts.use((c) => c.save(owner, { name: "Local" }));
        const id = yield* Schema.decodeUnknownEffect(ContactId)(contact["id"]);
        return yield* AddressBooks.use((b) => b.refresh(owner, id));
      }),
    );
    expect(exit.pipe(failureOf)).toMatchObject({ _tag: "Invalid" });
  });
});

describe("AddressBookHealthRepo", () => {
  test("writeHealth keeps the revision and listDue finds due books", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const book = yield* createBook;
        const health = yield* AddressBookHealthRepo;
        yield* health.writeHealth(WORKSPACE_A, book.id, {
          health: "unstable",
          outageId: "o1",
          unstableSince: "2026-12-01T00:00:00.000Z",
          consecutiveFailures: 2,
          probeAttempt: 1,
          lastProbeAt: "2026-12-01T00:00:00.000Z",
          nextProbeAt: "2026-12-01T00:05:00.000Z",
        });
        const due = yield* health.listDue("2026-12-01T00:05:00.000Z");
        const early = yield* health.listDue("2026-12-01T00:04:59.000Z");
        const view = yield* AddressBooks.use((b) => b.get(owner, book.id));
        return { book, due, early, view };
      }),
    );
    const { book, due, early, view } = successOf(exit);
    expect(EffectArray.map(due, (r) => r.bookId)).toEqual([book.id]);
    expect(due[0]?.connection.authCiphertext).not.toBeNull();
    expect(early).toEqual([]);
    expect(view).toMatchObject({ health: "unstable", revision: book.revision });
  });
});

describe("council fixes", () => {
  test("create replays on its request key; a malformed book id is NotFound", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const input = { name: "B", kind: "carddav", url: "https://dav.example.cz/b/" } as const;
        const key = RequestKey.make("create-b");
        const first = yield* books.create(owner, input, { requestKey: key });
        const again = yield* books.create(owner, input, { requestKey: key });
        const mismatch = yield* Effect.flip(
          books.create(owner, { ...input, name: "Different" }, { requestKey: key }),
        );
        expect(mismatch).toEqual(Conflict.make({ reason: "idempotency_mismatch" }));
        const listed = yield* books.list(owner);
        const malformed = yield* Effect.flip(books.get(owner, "not-a-uuid"));
        return { first, again, listed, malformed };
      }),
    );
    const { first, again, listed, malformed } = successOf(exit);
    expect(again.id).toBe(first.id);
    expect(listed).toHaveLength(1);
    expect(malformed).toMatchObject({ _tag: "NotFound" });
  });

  test("a new URL drops the credentials; URLs with userinfo are Invalid", async () => {
    const ctx = setup();
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const book = yield* createBook;
        const renamed = yield* books.update(owner, book.id, {
          name: "Renamed",
          expectedRevision: book.revision,
        });
        const moved = yield* books.update(owner, book.id, {
          url: "https://other.example.cz/",
          expectedRevision: renamed.revision,
        });
        const userinfo = yield* Effect.flip(
          books.create(owner, { name: "x", kind: "carddav", url: "https://a:b@evil.example/" }),
        );
        return { renamed, moved, userinfo };
      }),
    );
    const { renamed, moved, userinfo } = successOf(exit);
    expect(renamed.hasCredentials).toBe(true);
    expect(moved.hasCredentials).toBe(false);
    expect(userinfo).toMatchObject({ _tag: "Invalid" });
  });

  test("fromIco on an anchor keeps the card's particulars", async () => {
    const ctx = setup();
    ctx.remote.cards.set("u1", card("u1", { ico: ACME_ICO }));
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const book = yield* createBook;
        const anchor = yield* AddressBooks.use((b) => b.adopt(owner, book.id, { uid: "u1" }));
        const looked = yield* Contacts.use((c) => c.fromIco(owner, ACME_ICO));
        return { anchor, looked };
      }),
    );
    const { anchor, looked } = successOf(exit);
    expect(looked["id"]).toBe(anchor.id);
    expect(looked["name"]).toBe(anchor.name);
    expect(looked["address"]).toEqual(anchor.address);
  });

  test("re-adopting works while the remote no longer lists the card; a malformed card IČO is dropped", async () => {
    const ctx = setup();
    ctx.remote.cards.set("u1", card("u1", { ico: "12345678" }));
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const book = yield* createBook;
        const first = yield* books.adopt(owner, book.id, { uid: "u1" });
        ctx.remote.cards.delete("u1");
        const again = yield* books.adopt(owner, book.id, { uid: "u1" });
        const missing = yield* books.refresh(owner, first.id);
        yield* TestClock.adjust("1 hour");
        const stillMissing = yield* books.refresh(owner, first.id);
        return { first, again, missing, stillMissing };
      }),
    );
    const { first, again, missing, stillMissing } = successOf(exit);
    expect(first.ico).toBeNull();
    expect(again.id).toBe(first.id);
    expect(stillMissing.contact.remote?.missingAt).toBe(missing.contact.remote?.missingAt ?? "");
  });
});

/** A remote whose `list` lets a concurrent write run, then records whether it got through. */
const racingSetup = () => {
  const cards = new Map<string, RemoteCard>();
  const log: Array<string> = [];
  const gates: Array<Deferred.Deferred<void>> = [];
  const seen: Array<boolean> = [];
  const remote = Layer.succeed(RemoteAddressBook, {
    probe: () => Effect.void,
    list: () =>
      Effect.gen(function* () {
        const entered = gates[0];
        if (entered !== undefined) {
          yield* Deferred.succeed(entered, undefined);
          yield* Effect.yieldNow.pipe(Effect.repeat({ times: 500 }));
          seen.push(log.includes("write"));
        }
        return [...cards.values()];
      }),
    fetchCard: (_book, ref) =>
      Effect.sync(() => {
        const found = cards.get(ref.uid);
        return found === undefined
          ? ({ _tag: "Missing" } as const)
          : ({ _tag: "Fresh", card: found } as const);
      }),
  });
  const layer = AddressBooksLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        AddressBookHealthRepoLive,
        AddressBookAnchorsLive,
        AddressBookProbeJobsMemory,
        AlertsTestLayer,
        RecurringRepoMemory,
        RecurringWakeupsMemory,
      ),
    ),
    Layer.provideMerge(Layer.mergeAll(AddressBooksRepoMemory, ContactsBackendRepoMemory)),
    Layer.provide(Layer.merge(remote, sealedBox)),
    Layer.provideMerge(ContactsTestLayer),
  );
  const race = (
    op: (books: AddressBooks["Service"], bookId: string) => Effect.Effect<unknown, CoreError>,
  ) =>
    runTest(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const book = yield* createBook;
        const entered = yield* Deferred.make<void>();
        gates.push(entered);
        const write = Deferred.await(entered).pipe(
          Effect.andThen(books.setBackend(owner, { backend: "builtin" })),
          Effect.tap(() => Effect.sync(() => log.push("write"))),
        );
        yield* Effect.all([op(books, book.id), write], { concurrency: 2 });
        return seen[0] ?? false;
      }).pipe(Effect.provide(layer)),
      { registry },
    );
  return { cards, race };
};

describe("remote reads run outside every transaction", () => {
  test("browse and adopt let a concurrent write commit during the remote read", async () => {
    for (const op of [
      (books: AddressBooks["Service"], id: string) => books.browse(owner, id, {}),
      (books: AddressBooks["Service"], id: string) => books.adopt(owner, id, { uid: "u1" }),
    ]) {
      const ctx = racingSetup();
      ctx.cards.set("u1", card("u1"));
      const exit = await ctx.race(op);
      expect(exit.pipe(successOf)).toBe(true);
    }
  });

  test("a book that anchors contacts cannot be removed", async () => {
    const ctx = setup();
    ctx.remote.cards.set("u1", card("u1"));
    const exit = await ctx.run(
      owner,
      Effect.gen(function* () {
        const books = yield* AddressBooks;
        const book = yield* createBook;
        yield* books.adopt(owner, book.id, { uid: "u1" });
        return yield* Effect.flip(books.remove(owner, book.id, book.revision));
      }),
    );
    expect(exit.pipe(successOf)).toMatchObject({
      _tag: "Invalid",
      issues: [{ params: { reason: "in_use" } }],
    });
  });
});
