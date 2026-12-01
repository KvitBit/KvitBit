/**
 * `AddressBookHealthRepo` over `AddressBooksRepo` and `ContactsRepo`, so the memory and SQL
 * compositions share it. Each write locks the row and `overwrite`s it in its own transaction
 * (a savepoint inside the caller's): health and missing marks are not user edits and keep
 * `revision`.
 */
import type { ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { CoreStore } from "../../store/CoreStore";
import { ContactsRepo } from "../contacts/repo";
import type { AddressBookHealthPatch, AddressBookHealthRow } from "./healthRepo";
import { AddressBookHealthRepo } from "./healthRepo";
import type { AddressBookRow } from "./model";
import { AddressBooksRepo } from "./repo";

const toHealthRow = (row: AddressBookRow): AddressBookHealthRow => ({
  workspaceId: row.workspaceId,
  bookId: row.id,
  name: row.name,
  connection: { kind: row.kind, url: row.url, authCiphertext: row.authCiphertext },
  health: row.health,
  outageId: row.outageId,
  unstableSince: row.unstableSince,
  consecutiveFailures: row.consecutiveFailures,
  probeAttempt: row.probeAttempt,
  lastProbeAt: row.lastProbeAt,
  nextProbeAt: row.nextProbeAt,
});

export const AddressBookHealthRepoLive: Layer.Layer<
  AddressBookHealthRepo,
  never,
  AddressBooksRepo | ContactsRepo | CoreStore
> = Layer.effect(
  AddressBookHealthRepo,
  Effect.gen(function* () {
    const books = yield* AddressBooksRepo;
    const contacts = yield* ContactsRepo;
    const store = yield* CoreStore;
    return AddressBookHealthRepo.of({
      listDue: Effect.fn("AddressBookHealthRepo.listDue")((now: string) =>
        Effect.map(books.listDue(now), EffectArray.map(toHealthRow)),
      ),
      get: Effect.fn("AddressBookHealthRepo.get")((workspaceId: WorkspaceId, bookId: string) =>
        // Locks the row; nested in a caller's transaction the lock holds until its commit.
        Effect.map(books.lock(workspaceId, bookId), toHealthRow).pipe(store.transaction),
      ),
      // A book deleted since it was listed has no health left to write.
      writeHealth: Effect.fn("AddressBookHealthRepo.writeHealth")(
        (workspaceId: WorkspaceId, bookId: string, patch: AddressBookHealthPatch) =>
          books.lock(workspaceId, bookId).pipe(
            Effect.flatMap((row) => books.overwrite({ ...row, ...patch })),
            Effect.asVoid,
            store.transaction,
            Effect.catchTag("NotFound", () => Effect.void),
          ),
      ),
      markMissing: Effect.fn("AddressBookHealthRepo.markMissing")(
        (workspaceId: WorkspaceId, contactId: ContactId, at: string) =>
          contacts.lock(workspaceId, contactId).pipe(
            Effect.flatMap((row) =>
              row.remote === undefined
                ? Effect.void
                : contacts
                    .overwrite({
                      ...row,
                      remote: { ...row.remote, missingAt: row.remote.missingAt ?? at },
                    })
                    .pipe(
                      Effect.catchTag("UniqueViolation", (v) => Effect.die(v)),
                      Effect.asVoid,
                    ),
            ),
            store.transaction,
          ),
      ),
    });
  }),
);
