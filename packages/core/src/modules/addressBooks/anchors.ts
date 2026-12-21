/**
 * BYO anchors (carddav-design §2-§4): adopt inserts the anchor of a card read live outside the
 * transaction; refresh fetches conditionally outside it and then writes particulars in a short
 * transaction through `contact_sync_state`, which never bumps `revision`.
 */
import type { Caller, ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import { Conflict, ContactId as ContactIdSchema, NotFound } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { appendAudit } from "../../shared/audit";
import { newId } from "../../shared/ids";
import type { StoreUnavailable, UniqueViolation } from "../../store/CoreStore";
import { CoreStore } from "../../store/CoreStore";
import type { ContactRow } from "../contacts/model";
import { normalizeDefaults, toContactView, uniqueRoles } from "../contacts/model";
import {
  CONTACTS_ACTIVE_ICO_UNIQUE,
  CONTACTS_REMOTE_UID_UNIQUE,
  type ContactRemoteRefreshPatch,
  ContactsRepo,
} from "../contacts/repo";
import { validateIco } from "../workspaces/registry";
import type { AddressBookRow, AdoptInput } from "./model";
import type { CardFetch, RemoteBookConnection, RemoteCard } from "./ports";
import { RemoteAddressBook } from "./ports";
import { recordRefresh, refreshEvent } from "./probe";
import { cardParticulars, connectionOf, remoteFailure } from "./remote";
import type { RefreshOutcome } from "./service";

export const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const duplicateIco = Conflict.make({ reason: "duplicate" });

/** The card behind `uid`, read live: listed from the index, then fetched fresh. */
export const readCard = Effect.fn("AddressBooks.readCard")(function* (
  book: AddressBookRow,
  uid: string,
) {
  const remote = yield* RemoteAddressBook;
  const connection = yield* connectionOf(book, "interactive");
  const cards = yield* remote
    .list(book.workspaceId, book.id, connection)
    .pipe(Effect.mapError(remoteFailure));
  const listed = EffectArray.findFirst(cards, (card) => card.uid === uid);
  if (Option.isNone(listed)) return yield* NotFound.make({ entity: "Contact", id: uid });
  const fetched = yield* remote
    .fetchCard(connection, { href: listed.value.href, uid, etag: null })
    .pipe(Effect.mapError(remoteFailure));
  if (fetched._tag === "Missing") return yield* NotFound.make({ entity: "Contact", id: uid });
  return fetched._tag === "Fresh" ? fetched.card : listed.value;
});

const anchorRow = (
  workspaceId: WorkspaceId,
  id: ContactId,
  bookId: string,
  card: RemoteCard,
  input: AdoptInput,
  now: string,
): ContactRow => ({
  id,
  workspaceId,
  revision: 1,
  roles: uniqueRoles(input.roles ?? ["customer"]),
  ...cardParticulars({ card, fallbackCountry: "CZ" }),
  ico: input.ico !== undefined ? input.ico : card.ico,
  dic: input.dic !== undefined ? input.dic : card.dic,
  legalForm: input.legalForm ?? null,
  billingEmails: [],
  defaults: normalizeDefaults(undefined),
  registryFetchedAt: null,
  remote: {
    bookId,
    uid: card.uid,
    uidSynthetic: card.uidSynthetic,
    href: card.href,
    etag: card.etag,
    particularsAt: now,
    missingAt: null,
  },
  archivedAt: null,
  createdAt: now,
  updatedAt: now,
});

const checkedIco = (ico: string | null): Effect.Effect<string | null> =>
  ico === null
    ? Effect.succeed(null)
    : validateIco(ico, ["ico"]).pipe(
        Effect.as(ico),
        Effect.catchTag("Invalid", () => Effect.succeed(null)),
      );

/** Inside the transaction: the existing anchor, else a new one through the IČO index. */
export const insertAnchor = Effect.fn("AddressBooks.insertAnchor")(function* (
  caller: Caller,
  workspaceId: WorkspaceId,
  bookId: string,
  card: RemoteCard,
  input: AdoptInput,
) {
  const repo = yield* ContactsRepo;
  const existing = yield* repo.findByRemoteUid(workspaceId, bookId, card.uid);
  if (Option.isSome(existing)) return existing.value;
  const id = yield* newId(ContactIdSchema.make);
  const now = yield* nowIso;
  // A malformed X-KVITBIT-ICO is ignored rather than stored.
  const cardIco = yield* checkedIco(card.ico);
  const row = anchorRow(workspaceId, id, bookId, { ...card, ico: cardIco }, input, now);
  if (row.ico !== null) {
    const holder = yield* repo.findActiveByIco(workspaceId, row.ico);
    if (Option.isSome(holder)) return yield* duplicateIco;
  }
  const inserted = yield* repo
    .insert(row)
    .pipe(
      Effect.catchTag("UniqueViolation", (v) =>
        onAnchorViolation(workspaceId, bookId, card.uid, v),
      ),
    );
  if (inserted.id === row.id) {
    yield* appendAudit(caller, {
      workspaceId,
      subject: { entity: "Contact", id: inserted.id },
      action: "contact.adopt",
      revision: inserted.revision,
      changes: [],
    });
  }
  return inserted;
});

/** A concurrent adopt of the same card returns its anchor; a taken IČO is the duplicate. */
const onAnchorViolation = (
  workspaceId: WorkspaceId,
  bookId: string,
  uid: string,
  violation: UniqueViolation,
): Effect.Effect<ContactRow, Conflict | StoreUnavailable, ContactsRepo> => {
  const known = [CONTACTS_ACTIVE_ICO_UNIQUE, CONTACTS_REMOTE_UID_UNIQUE];
  if (!known.includes(violation.constraint)) return Effect.die(violation);
  // A concurrent adopt of the same card wins either index; only another Contact's IČO conflicts.
  return Effect.flatMap(
    ContactsRepo.use((repo) => repo.findByRemoteUid(workspaceId, bookId, uid)),
    (found) => {
      if (Option.isSome(found)) return Effect.succeed(found.value);
      return violation.constraint === CONTACTS_ACTIVE_ICO_UNIQUE
        ? Effect.fail(duplicateIco)
        : Effect.die(violation);
    },
  );
};

/** A card that now answers with another UID is not this anchor's card any more. */
const sameCard = (row: ContactRow, fetch: CardFetch): CardFetch =>
  fetch._tag === "Fresh" && fetch.card.uid !== row.remote?.uid ? { _tag: "Missing" } : fetch;

/** Refresh patch for `contact_sync_state` (`contacts.revision` stays unchanged). */
const refreshPatch = (
  row: ContactRow,
  fetch: CardFetch,
  now: string,
): ContactRemoteRefreshPatch | null => {
  const remote = row.remote;
  if (remote === undefined) return null;
  // A repeated 404 keeps the time the card first went missing.
  if (fetch._tag === "Missing") {
    return {
      href: remote.href,
      etag: remote.etag,
      particularsAt: remote.particularsAt,
      missingAt: remote.missingAt ?? now,
      updatedAt: row.updatedAt,
    };
  }
  if (fetch._tag === "NotModified") {
    return {
      href: remote.href,
      etag: remote.etag,
      particularsAt: now,
      missingAt: null,
      updatedAt: row.updatedAt,
    };
  }
  return {
    href: fetch.card.href,
    etag: fetch.card.etag,
    particularsAt: now,
    missingAt: null,
    updatedAt: now,
    particulars: cardParticulars({ card: fetch.card, fallbackCountry: row.address.country }),
  };
};

const OUTCOME = {
  Fresh: "updated",
  NotModified: "not_modified",
  Missing: "missing",
} as const satisfies Record<CardFetch["_tag"], RefreshOutcome>;

/** Writes one fetch result onto `contact_sync_state` in a short transaction. */
export const applyFetch = Effect.fn("AddressBooks.applyFetch")(function* (
  workspaceId: WorkspaceId,
  contactId: ContactId,
  fetch: CardFetch,
) {
  const store = yield* CoreStore;
  const repo = yield* ContactsRepo;
  const row = yield* store.transaction(
    Effect.gen(function* () {
      const current = yield* repo.lock(workspaceId, contactId);
      const now = yield* nowIso;
      const effective = sameCard(current, fetch);
      const patch = refreshPatch(current, effective, now);
      const stored =
        patch === null ? current : yield* repo.applyRemoteRefresh(workspaceId, contactId, patch);
      return { stored, outcome: OUTCOME[effective._tag] };
    }),
  );
  return { outcome: row.outcome, contact: toContactView(row.stored) };
});

/** Conditional fetch of the anchor's card, outside any transaction. */
export const fetchAnchor = Effect.fn("AddressBooks.fetchAnchor")(function* (
  book: AddressBookRow,
  remote: NonNullable<ContactRow["remote"]>,
  timeout: RemoteBookConnection["timeout"],
) {
  const client = yield* RemoteAddressBook;
  const connection = yield* connectionOf(book, timeout);
  const result = yield* Effect.result(
    client.fetchCard(connection, { href: remote.href, uid: remote.uid, etag: remote.etag }),
  );
  // Every refresh outcome drives the server health machine (design §5), after the remote call.
  const error = Result.isFailure(result) ? result.failure : null;
  yield* recordRefresh(book.workspaceId, book.id, refreshEvent(error));
  if (Result.isFailure(result))
    return yield* Effect.fail(result.failure).pipe(Effect.mapError(remoteFailure));
  return result.success;
});
