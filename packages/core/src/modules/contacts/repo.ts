/**
 * `ContactsRepo`: the Contacts module's repository port (conventions in src/store/tables.ts) and
 * its in-memory implementation on `MemoryTables`.
 */

import {
  type Conflict,
  type ContactId,
  ContactId as ContactIdSchema,
  type ContactRole,
  type NotFound,
  type WorkspaceId,
  WorkspaceId as WorkspaceIdSchema,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import type { StoreUnavailable, UniqueViolation } from "../../store/CoreStore";
import { type Collection, defineCollection, MemoryTables } from "../../store/tables";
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

const ContactSyncStateSchema = Schema.Struct({
  id: ContactIdSchema,
  workspaceId: WorkspaceIdSchema,
  revision: Schema.Int,
  remoteHref: Schema.String,
  remoteEtag: Schema.NullOr(Schema.String),
  particularsAt: Schema.NullOr(Schema.String),
  remoteMissingAt: Schema.NullOr(Schema.String),
  cachedName: Schema.NullOr(Schema.String),
  cachedStreet: Schema.NullOr(Schema.String),
  cachedCity: Schema.NullOr(Schema.String),
  cachedPostalCode: Schema.NullOr(Schema.String),
  cachedCountry: Schema.NullOr(Schema.String),
  cachedPhone: Schema.NullOr(Schema.String),
  cachedNote: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
type ContactSyncStateRow = typeof ContactSyncStateSchema.Type;

const ContactSyncStateTable = defineCollection<ContactSyncStateRow>({
  name: "contact_sync_state",
  entity: "Contact",
  schema: ContactSyncStateSchema,
  sync: [{ collection: "contacts", entityId: (row) => row.id }],
});

export interface ContactRemoteRefreshPatch {
  readonly href: string;
  readonly etag: string | null;
  readonly particularsAt: string | null;
  readonly missingAt: string | null;
  readonly updatedAt: string;
  readonly particulars?: Pick<ContactRow, "name" | "address" | "phone" | "note"> | undefined;
}

const mergeSyncState = (row: ContactRow, sync: Option.Option<ContactSyncStateRow>): ContactRow => {
  if (Option.isNone(sync) || row.remote === undefined) return row;
  const s = sync.value;
  const particulars =
    s.cachedName === null
      ? {}
      : {
          name: s.cachedName,
          address: {
            street: s.cachedStreet,
            city: s.cachedCity,
            postalCode: s.cachedPostalCode,
            country: s.cachedCountry ?? row.address.country,
          },
          phone: s.cachedPhone,
          note: s.cachedNote,
        };
  return {
    ...row,
    ...particulars,
    remote: {
      ...row.remote,
      href: s.remoteHref,
      etag: s.remoteEtag,
      particularsAt: s.particularsAt,
      missingAt: s.remoteMissingAt,
    },
    updatedAt: Order.max(Order.String)(s.updatedAt, row.updatedAt),
  };
};

export interface ContactSearch {
  /** Case- and diacritics-insensitive substring of name, IČO, DIČ or a billing email. */
  readonly text?: string | undefined;
  readonly role?: ContactRole | undefined;
  /** Exact normalized IČO match. */
  readonly ico?: string | undefined;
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
     * Persists a BYO CardDAV refresh into `contact_sync_state` without bumping `contacts.revision`
     * (carddav-design §4). Lock the Contact first.
     */
    readonly applyRemoteRefresh: (
      workspaceId: WorkspaceId,
      id: ContactId,
      patch: ContactRemoteRefreshPatch,
    ) => Effect.Effect<ContactRow, NotFound | StoreUnavailable>;
    /**
     * Marks a remote card missing in `contact_sync_state` without bumping `contacts.revision`.
     * Preserves an earlier `missingAt` timestamp.
     */
    readonly markRemoteMissing: (
      workspaceId: WorkspaceId,
      id: ContactId,
      at: string,
    ) => Effect.Effect<void, NotFound | StoreUnavailable>;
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
  (query.ico === undefined || row.ico === query.ico) &&
  (folded === "" || matchesText(row, folded));

const compareByNameThenId = (a: ContactRow, b: ContactRow): number => {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
};

const isAfterCursor = (
  row: ContactRow,
  after: readonly [name: string, id: string] | undefined,
): boolean =>
  after === undefined || row.name > after[0] || (row.name === after[0] && row.id > after[1]);

const nextSyncStateRow = (
  current: ContactRow,
  existing: Option.Option<ContactSyncStateRow>,
  patch: ContactRemoteRefreshPatch,
): ContactSyncStateRow => {
  const prev = Option.getOrUndefined(existing);
  const p = patch.particulars;
  return {
    id: current.id,
    workspaceId: current.workspaceId,
    revision: prev?.revision ?? 1,
    remoteHref: patch.href,
    remoteEtag: patch.etag,
    particularsAt: patch.particularsAt,
    remoteMissingAt: patch.missingAt,
    cachedName: p !== undefined ? p.name : (prev?.cachedName ?? null),
    cachedStreet: p !== undefined ? p.address.street : (prev?.cachedStreet ?? null),
    cachedCity: p !== undefined ? p.address.city : (prev?.cachedCity ?? null),
    cachedPostalCode: p !== undefined ? p.address.postalCode : (prev?.cachedPostalCode ?? null),
    cachedCountry: p !== undefined ? p.address.country : (prev?.cachedCountry ?? null),
    cachedPhone: p !== undefined ? p.phone : (prev?.cachedPhone ?? null),
    cachedNote: p !== undefined ? p.note : (prev?.cachedNote ?? null),
    updatedAt: patch.updatedAt,
  };
};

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
    const tables = yield* MemoryTables;
    const table = tables.collection(ContactsTable);
    const syncTable = tables.collection(ContactSyncStateTable);
    const hydrate = hydrateContact(syncTable);
    const hydrateOption = hydrateContactOption(syncTable);
    return {
      get: Effect.fn("ContactsRepo.get")((workspaceId, id) =>
        Effect.flatMap(table.get(workspaceId, id), hydrate),
      ),
      getForUpdate: Effect.fn("ContactsRepo.getForUpdate")((workspaceId, id, expectedRevision) =>
        Effect.flatMap(table.getForUpdate(workspaceId, id, expectedRevision), hydrate),
      ),
      lock: Effect.fn("ContactsRepo.lock")((workspaceId, id) =>
        Effect.flatMap(table.lock(workspaceId, id), hydrate),
      ),
      findActiveByIco: Effect.fn("contacts.activeByIco")((workspaceId, ico) =>
        Effect.flatMap(
          table.findUnique(CONTACTS_ACTIVE_ICO_UNIQUE, [ico], workspaceId),
          hydrateOption,
        ),
      ),
      insert: insertMemoryContact(table, syncTable),
      update: Effect.fn("ContactsRepo.update")((next, expectedRevision) =>
        Effect.flatMap(table.update(next, expectedRevision), hydrate),
      ),
      applyRemoteRefresh: applyMemoryRefresh(table, syncTable),
      markRemoteMissing: markMemoryMissing(table, syncTable),
      findByRemoteUid: Effect.fn("ContactsRepo.findByRemoteUid")((workspaceId, bookId, uid) =>
        Effect.flatMap(
          table.findUnique(CONTACTS_REMOTE_UID_UNIQUE, [bookId, uid], workspaceId),
          hydrateOption,
        ),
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
      search: searchMemoryContacts(table, syncTable),
    };
  }),
);

type SyncCollection = Collection<ContactSyncStateRow>;
type ContactsCollection = Collection<ContactRow>;

function hydrateContact(syncTable: SyncCollection) {
  return (row: ContactRow) =>
    row.remote === undefined
      ? Effect.succeed(row)
      : Effect.map(syncTable.find(row.workspaceId, row.id), (s) => mergeSyncState(row, s));
}

function hydrateContactOption(syncTable: SyncCollection) {
  return (opt: Option.Option<ContactRow>) =>
    Option.isNone(opt)
      ? Effect.succeed(Option.none<ContactRow>())
      : Effect.asSome(hydrateContact(syncTable)(opt.value));
}

function writeContactSyncState(syncTable: SyncCollection) {
  return Effect.fnUntraced(function* (current: ContactRow, patch: ContactRemoteRefreshPatch) {
    const existing = yield* syncTable.find(current.workspaceId, current.id);
    const nextRow = nextSyncStateRow(current, existing, patch);
    if (Option.isSome(existing)) {
      const saved = yield* syncTable.update(nextRow, existing.value.revision).pipe(
        Effect.catchTags({
          NotFound: Effect.die,
          Conflict: Effect.die,
          UniqueViolation: Effect.die,
        }),
      );
      return mergeSyncState(current, Option.some(saved));
    }
    const saved = yield* syncTable
      .insert(nextRow)
      .pipe(Effect.catchTag("UniqueViolation", (e) => Effect.die(e)));
    return mergeSyncState(current, Option.some(saved));
  });
}

function filterContactsPage(
  hydrated: ReadonlyArray<ContactRow>,
  query: ContactSearch,
): ReadonlyArray<ContactRow> {
  const folded = query.text === undefined ? "" : foldText(query.text);
  const sorted = hydrated.slice().sort(compareByNameThenId);
  return EffectArray.filter(
    sorted,
    (row) => isAfterCursor(row, query.after) && matchesSearch(row, query, folded),
  ).slice(0, query.limit);
}

function searchMemoryContacts(table: ContactsCollection, syncTable: SyncCollection) {
  return Effect.fn("ContactsRepo.search")((workspaceId: WorkspaceId, query: ContactSearch) =>
    Effect.flatMap(table.list(workspaceId, { where: { archivedAt: null } }), (rows) =>
      Effect.map(Effect.forEach(rows, hydrateContact(syncTable), { concurrency: 1 }), (hydrated) =>
        filterContactsPage(hydrated, query),
      ),
    ),
  );
}

function applyMemoryRefresh(table: ContactsCollection, syncTable: SyncCollection) {
  return Effect.fn("ContactsRepo.applyRemoteRefresh")(function* (
    workspaceId: WorkspaceId,
    id: ContactId,
    patch: ContactRemoteRefreshPatch,
  ) {
    const current = yield* table.lock(workspaceId, id);
    if (current.remote === undefined) return current;
    return yield* writeContactSyncState(syncTable)(current, patch);
  });
}

function markMemoryMissing(table: ContactsCollection, syncTable: SyncCollection) {
  return Effect.fn("ContactsRepo.markRemoteMissing")(function* (
    workspaceId: WorkspaceId,
    id: ContactId,
    at: string,
  ) {
    const current = yield* Effect.flatMap(table.lock(workspaceId, id), hydrateContact(syncTable));
    if (current.remote === undefined) return;
    yield* writeContactSyncState(syncTable)(current, {
      href: current.remote.href,
      etag: current.remote.etag,
      particularsAt: current.remote.particularsAt,
      missingAt: current.remote.missingAt ?? at,
      updatedAt: current.updatedAt,
    });
  });
}

function insertMemoryContact(table: ContactsCollection, syncTable: SyncCollection) {
  return Effect.fn("ContactsRepo.insert")(function* (row: ContactRow) {
    const inserted = yield* table.insert(row);
    if (inserted.remote === undefined) return inserted;
    yield* writeContactSyncState(syncTable)(inserted, {
      href: inserted.remote.href,
      etag: inserted.remote.etag,
      particularsAt: inserted.remote.particularsAt,
      missingAt: inserted.remote.missingAt,
      updatedAt: inserted.updatedAt,
    });
    return inserted;
  });
}
