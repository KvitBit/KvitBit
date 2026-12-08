/**
 * `ContactsRepo`: the Contacts module's repository port (conventions in src/store/tables.ts) and
 * its in-memory implementation on `MemoryTables`.
 */

import type {
  Conflict,
  ContactId,
  ContactRole,
  NotFound,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import * as EffectString from "effect/String";
import type { StoreUnavailable, UniqueViolation } from "../../store/CoreStore";
import { defineCollection, MemoryTables } from "../../store/tables";
import { foldText } from "./input";
import type { ContactRow } from "./model";
import { ContactRowSchema } from "./model";

/** IČO is unique per Workspace among active Contacts (core-ports 4.2). */
export const CONTACTS_ACTIVE_ICO_UNIQUE = "contacts_active_ico_unique";

/** One anchor per remote card: `(workspace_id, book_id, remote_uid)` (carddav-design §2). */
export const CONTACTS_REMOTE_UID_UNIQUE = "contacts_remote_uid_unique";

export const ContactsTable = defineCollection<ContactRow>({
  name: "contacts",
  entity: "Contact",
  schema: ContactRowSchema,
  sync: [{ collection: "contacts" }],
  unique: [
    {
      name: CONTACTS_ACTIVE_ICO_UNIQUE,
      scope: "workspace",
      key: (c) => (c.archivedAt === null && c.ico !== null ? [c.ico] : null),
    },
    {
      name: CONTACTS_REMOTE_UID_UNIQUE,
      scope: "workspace",
      key: (c) => (c.remote === undefined ? null : [c.remote.bookId, c.remote.uid]),
    },
  ],
});

export interface ContactSearch {
  /** Case- and diacritics-insensitive substring of name, IČO, DIČ or a billing email. */
  readonly text?: string | undefined;
  readonly role?: ContactRole | undefined;
  /** Keyset: the `(name, id)` of the last row of the previous page. */
  readonly after?: readonly [name: string, id: string] | undefined;
  readonly limit: number;
}

export class ContactsRepo extends Context.Service<
  ContactsRepo,
  {
    readonly get: (
      workspaceId: WorkspaceId,
      id: ContactId,
    ) => Effect.Effect<ContactRow, NotFound | StoreUnavailable>;
    readonly getForUpdate: (
      workspaceId: WorkspaceId,
      id: ContactId,
      expectedRevision: number,
    ) => Effect.Effect<ContactRow, NotFound | Conflict | StoreUnavailable>;
    readonly lock: (
      workspaceId: WorkspaceId,
      id: ContactId,
    ) => Effect.Effect<ContactRow, NotFound | StoreUnavailable>;
    /** The active (not archived) Contact with this IČO. */
    readonly findActiveByIco: (
      workspaceId: WorkspaceId,
      ico: string,
    ) => Effect.Effect<Option.Option<ContactRow>, StoreUnavailable>;
    readonly insert: (
      row: ContactRow,
    ) => Effect.Effect<ContactRow, UniqueViolation | StoreUnavailable>;
    readonly update: (
      next: ContactRow,
      expectedRevision: number,
    ) => Effect.Effect<ContactRow, NotFound | Conflict | UniqueViolation | StoreUnavailable>;
    /**
     * Stores `next` keeping the stored revision (no compare-and-set, no bump): BYO refresh and
     * missing marks, which are not user edits (carddav-design §4). Lock the row first.
     */
    readonly overwrite: (
      next: ContactRow,
    ) => Effect.Effect<ContactRow, NotFound | UniqueViolation | StoreUnavailable>;
    /** The anchor of one remote card, archived or not. */
    readonly findByRemoteUid: (
      workspaceId: WorkspaceId,
      bookId: string,
      uid: string,
    ) => Effect.Effect<Option.Option<ContactRow>, StoreUnavailable>;
    /** The anchors of the given cards of a book (browse's `contactId` lookup); creates nothing. */
    readonly anchorsOf: (
      workspaceId: WorkspaceId,
      bookId: string,
      uids: ReadonlyArray<string>,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly uid: string; readonly id: ContactId }>,
      StoreUnavailable
    >;
    /** Every Contact anchoring a card of this book, missing and archived ones included. */
    readonly anchorsOnBook: (
      workspaceId: WorkspaceId,
      bookId: string,
    ) => Effect.Effect<ReadonlyArray<ContactId>, StoreUnavailable>;
    /** Whether any Contact anchors a card of this book. */
    readonly hasAnchors: (
      workspaceId: WorkspaceId,
      bookId: string,
    ) => Effect.Effect<boolean, StoreUnavailable>;
    /** Active Contacts matching the filter, by name then id ascending. */
    readonly search: (
      workspaceId: WorkspaceId,
      query: ContactSearch,
    ) => Effect.Effect<ReadonlyArray<ContactRow>, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/contacts/repo/ContactsRepo") {}

const matchesText = (row: ContactRow, folded: string): boolean =>
  EffectArray.some(
    [row.name, row.ico, row.dic, ...row.billingEmails],
    (value) => value !== null && EffectString.includes(folded)(foldText(value)),
  );

const matchesSearch = (row: ContactRow, query: ContactSearch, folded: string): boolean =>
  (query.role === undefined || row.roles.includes(query.role)) &&
  (folded === "" || matchesText(row, folded));

/** `(uid, id)` of the rows anchoring cards of `bookId`, limited to `uids` when given. */
const anchorEntries = (
  rows: ReadonlyArray<ContactRow>,
  bookId: string,
  uids?: ReadonlyArray<string>,
): ReadonlyArray<{ readonly uid: string; readonly id: ContactId }> => {
  const wanted = uids === undefined ? null : new Set(uids);
  return EffectArray.flatMap(rows, ({ id, remote }) => {
    if (remote?.bookId !== bookId) return [];
    return wanted === null || wanted.has(remote.uid) ? [{ uid: remote.uid, id }] : [];
  });
};

/** `ContactsRepo` on `MemoryTables` (tests and the in-memory composition). */
export const ContactsRepoMemory: Layer.Layer<ContactsRepo, never, MemoryTables> = Layer.effect(
  ContactsRepo,
  Effect.gen(function* () {
    const table = (yield* MemoryTables).collection(ContactsTable);
    return {
      get: Effect.fn("ContactsRepo.get")((workspaceId, id) => table.get(workspaceId, id)),
      getForUpdate: Effect.fn("ContactsRepo.getForUpdate")((workspaceId, id, expectedRevision) =>
        table.getForUpdate(workspaceId, id, expectedRevision),
      ),
      lock: Effect.fn("ContactsRepo.lock")((workspaceId, id) => table.lock(workspaceId, id)),
      findActiveByIco: Effect.fn("contacts.activeByIco")((workspaceId, ico) =>
        table.findUnique(CONTACTS_ACTIVE_ICO_UNIQUE, [ico], workspaceId),
      ),
      insert: Effect.fn("ContactsRepo.insert")((row) => table.insert(row)),
      update: Effect.fn("ContactsRepo.update")((next, expectedRevision) =>
        table.update(next, expectedRevision),
      ),
      overwrite: Effect.fn("ContactsRepo.overwrite")((next) => table.overwrite(next)),
      findByRemoteUid: Effect.fn("ContactsRepo.findByRemoteUid")((workspaceId, bookId, uid) =>
        table.findUnique(CONTACTS_REMOTE_UID_UNIQUE, [bookId, uid], workspaceId),
      ),
      anchorsOf: Effect.fn("ContactsRepo.anchorsOf")((workspaceId, bookId, uids) =>
        Effect.map(table.list(workspaceId), (rows) => anchorEntries(rows, bookId, uids)),
      ),
      anchorsOnBook: Effect.fn("ContactsRepo.anchorsOnBook")((workspaceId, bookId) =>
        Effect.map(table.list(workspaceId), (rows) =>
          EffectArray.map(anchorEntries(rows, bookId), (entry) => entry.id),
        ),
      ),
      hasAnchors: Effect.fn("ContactsRepo.hasAnchors")((workspaceId, bookId) =>
        Effect.map(table.list(workspaceId), (rows) => anchorEntries(rows, bookId).length > 0),
      ),
      search: Effect.fn("ContactsRepo.search")((workspaceId, query) =>
        Effect.map(
          table.list(
            workspaceId,
            query.after === undefined
              ? { where: { archivedAt: null }, orderBy: ["name"] }
              : { where: { archivedAt: null }, orderBy: ["name"], after: query.after },
          ),
          (rows) => {
            const folded = query.text === undefined ? "" : foldText(query.text);
            return EffectArray.filter(rows, (row) => matchesSearch(row, query, folded)).slice(
              0,
              query.limit,
            );
          },
        ),
      ),
    };
  }),
);
