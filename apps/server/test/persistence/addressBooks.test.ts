import { describe, expect, test } from "bun:test";
import { AddressBooksRepo, ContactsBackendRepo, ContactsRepo } from "@kvitbit/core";
import { ContactId, type WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import {
  AddressBooksRepoSql,
  ContactsBackendRepoSql,
} from "../../src/persistence/repos/addressBooks";
import { ContactsRepoSql } from "../../src/persistence/repos/contacts";
import { runStore, seedWorkspace } from "./support";

const Repos = Layer.mergeAll(AddressBooksRepoSql, ContactsBackendRepoSql, ContactsRepoSql);
const now = "2026-12-01T10:00:00.000Z";

const book = (workspaceId: WorkspaceId, name: string, nextProbeAt: string | null) => ({
  id: SecureRandom.uuidV7Unsafe(),
  workspaceId,
  revision: 1,
  name,
  kind: "carddav" as const,
  url: "https://dav.example/books/1/",
  authCiphertext: null,
  health: "healthy" as const,
  outageId: null,
  unstableSince: null,
  consecutiveFailures: 0,
  probeAttempt: 0,
  lastProbeAt: null,
  nextProbeAt,
  createdAt: now,
  updatedAt: now,
});

const remoteOf = (bookId: string, uid: string, etag = '"e1"', missingAt: string | null = null) => ({
  bookId,
  uid,
  uidSynthetic: true,
  href: `/books/1/${uid}.vcf`,
  etag,
  particularsAt: now,
  missingAt,
});

const contact = (workspaceId: WorkspaceId, uid: string) => ({
  id: ContactId.make(SecureRandom.uuidV7Unsafe()),
  workspaceId,
  revision: 1,
  roles: ["customer"] as const,
  name: `Contact ${uid}`,
  ico: null,
  dic: null,
  legalForm: null,
  address: { street: null, city: null, postalCode: null, country: "CZ" },
  billingEmails: [],
  phone: null,
  note: null,
  defaults: { reminderPolicy: { mode: "inherit" as const } },
  registryFetchedAt: null,
  archivedAt: null,
  createdAt: now,
  updatedAt: now,
});

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    AddressBooksRepo | ContactsBackendRepo | ContactsRepo | SqlClient.SqlClient
  >,
) => effect.pipe(Effect.provide(Repos), runStore);

describe("SQL address books", () => {
  test("contacts round-trip remote links, remote refresh keeps the revision, anchors", async () => {
    const result = await run(
      Effect.gen(function* () {
        const { workspaceId } = yield* seedWorkspace;
        const books = yield* AddressBooksRepo;
        const contacts = yield* ContactsRepo;
        const b = yield* books.insert(book(workspaceId, "Book", null));
        const anchored = yield* contacts.insert({
          ...contact(workspaceId, "u1"),
          remote: remoteOf(b.id, "u1"),
        });
        const plain = yield* contacts.insert(contact(workspaceId, "x"));
        const edited = yield* contacts.update({ ...anchored, name: "Edited" }, 1);
        const refreshed = yield* contacts.applyRemoteRefresh(workspaceId, edited.id, {
          href: "/books/1/u1.vcf",
          etag: '"e2"',
          particularsAt: now,
          missingAt: now,
          updatedAt: now,
        });
        const found = yield* contacts.findByRemoteUid(workspaceId, b.id, "u1");
        const duplicate = yield* Effect.flip(
          contacts.insert({ ...contact(workspaceId, "u1"), remote: remoteOf(b.id, "u1") }),
        );
        return {
          stored: yield* contacts.get(workspaceId, anchored.id),
          plain: yield* contacts.get(workspaceId, plain.id),
          refreshedRevision: refreshed.revision,
          duplicate,
          found: Option.map(found, (c) => c.id),
          anchors: yield* contacts.anchorsOf(workspaceId, b.id, ["u1", "u2"]),
          none: yield* contacts.anchorsOf(workspaceId, b.id, []),
          has: yield* contacts.hasAnchors(workspaceId, b.id),
          missingRefresh: yield* Effect.flip(
            contacts.applyRemoteRefresh(workspaceId, contact(workspaceId, "gone").id, {
              href: "/books/1/gone.vcf",
              etag: null,
              particularsAt: null,
              missingAt: now,
              updatedAt: now,
            }),
          ),
          anchoredId: anchored.id,
          bookId: b.id,
        };
      }),
    );
    expect(result.stored.revision).toBe(2);
    expect(result.refreshedRevision).toBe(2);
    expect(result.stored.name).toBe("Edited");
    expect(result.stored.remote).toEqual(remoteOf(result.bookId, "u1", '"e2"', now));
    expect("remote" in result.plain).toBe(false);
    expect(result.duplicate).toMatchObject({
      _tag: "UniqueViolation",
      constraint: "contacts_remote_uid_unique",
    });
    expect(result.found).toEqual(Option.some(result.anchoredId));
    expect(result.anchors).toEqual([{ uid: "u1", id: result.anchoredId }]);
    expect(result.none).toEqual([]);
    expect(result.has).toBe(true);
    expect(result.missingRefresh).toMatchObject({ _tag: "NotFound" });
  });

  test("books: writeHealth keeps revision, listDue is global, backend setting", async () => {
    const result = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const books = yield* AddressBooksRepo;
        const backend = yield* ContactsBackendRepo;
        const a = yield* seedWorkspace;
        const c = yield* seedWorkspace;
        const due = yield* books.insert(book(a.workspaceId, "Due", "2026-12-01T09:00:00.000Z"));
        yield* books.insert(book(a.workspaceId, "Later", "2026-12-02T09:00:00.000Z"));
        yield* books.insert(book(a.workspaceId, "Never", null));
        const other = yield* books.insert(book(c.workspaceId, "Other", now));
        yield* books.writeHealth(a.workspaceId, due.id, {
          health: "unstable",
          outageId: null,
          unstableSince: now,
          consecutiveFailures: 1,
          probeAttempt: 0,
          lastProbeAt: null,
          nextProbeAt: "2026-12-01T09:00:00.000Z",
        });
        const before = yield* backend.get(a.workspaceId);
        const revisionOf = () =>
          sql<{ revision: number }>`select revision from workspaces where id = ${a.workspaceId}`;
        const [wsBefore] = yield* revisionOf();
        yield* backend.set(a.workspaceId, { backend: "byo", addressBookId: due.id });
        const after = yield* backend.get(a.workspaceId);
        const [wsAfter] = yield* revisionOf();
        const inUse = yield* Effect.exit(books.remove(a.workspaceId, due.id, 1));
        yield* backend.set(a.workspaceId, { backend: "builtin" });
        const dueRows = yield* books.listDue(now);
        const listed = yield* books.list(a.workspaceId);
        return {
          stored: yield* books.get(a.workspaceId, due.id),
          due: Arr.map(dueRows, (row) => row.id),
          expectedDue: [due.id, other.id],
          before,
          after,
          dueId: due.id,
          revisions: [wsBefore?.revision, wsAfter?.revision],
          inUse: inUse._tag,
          reset: yield* backend.get(a.workspaceId),
          list: Arr.map(listed, (row) => row.name),
        };
      }),
    );
    expect(result.stored).toMatchObject({ revision: 1, health: "unstable", unstableSince: now });
    expect(result.due).toEqual(result.expectedDue);
    expect(result.before).toEqual({ backend: "builtin" });
    expect(result.after).toEqual({ backend: "byo", addressBookId: result.dueId });
    expect(result.revisions).toEqual([1, 1]);
    expect(result.inUse).toBe("Failure");
    expect(result.reset).toEqual({ backend: "builtin" });
    expect(result.list).toEqual(["Due", "Later", "Never"]);
  });
});
