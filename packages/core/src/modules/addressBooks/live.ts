/**
 * `AddressBooks` on CoreStore and the module's repositories. Manage takes `workspace.settings`
 * (owner and admin), the backend switch `contact.setBackend` (owner only); browse takes `contact.read`, adopt and refresh
 * `contact.write`. Remote reads and credential sealing run before any transaction.
 */
import type {
  Caller,
  ContactId,
  OnClaimError,
  RequestOptions,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { AddressBookId, Conflict, Invalid, NotFound } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { authorizeInWorkspace } from "../../policy/Policy";
import { sha256Hex } from "../../shared/hash";
import { withIdempotency } from "../../shared/idempotency";
import { type IdGenerator, newId } from "../../shared/ids";
import { CoreStore, type StoreUnavailable } from "../../store/CoreStore";
import { decodeInput, foldText, invalidAt } from "../contacts/input";
import { type ContactRow, ContactViewSchema, toContactView } from "../contacts/model";
import { ContactsRepo } from "../contacts/repo";
import type { Alerts } from "../notifications/emit";
import type { RecurringRepo } from "../recurring/repo";
import type { RecurringWakeups } from "../recurring/wakeups";
import { validateIco } from "../workspaces/registry";
import { applyFetch, fetchAnchor, insertAnchor, nowIso, readCard } from "./anchors";
import type { AddressBookHealthRepo } from "./healthRepo";
import type { AddressBookProbeJobs } from "./jobs";
import type {
  AddressBookInput,
  AddressBookRow,
  AdoptInput as AdoptInputType,
  BrowseCard,
  ContactsBackendSetting,
} from "./model";
import {
  AddressBookInput as AddressBookInputSchema,
  AddressBookViewSchema,
  AdoptInput,
  ContactsBackendSetting as ContactsBackendSettingSchema,
  toAddressBookView,
} from "./model";
import { RemoteAddressBook, type RemoteCard, type SecretBox } from "./ports";
import { type AddressBookAnchors, markCardMissing } from "./probe";
import { connectionOf, remoteFailure, sealCredentials } from "./remote";
import { AddressBooksRepo, ContactsBackendRepo } from "./repo";

const BROWSE_PAGE_SIZE = 50;
const BROWSE_PAGE_MAX = 100;

const inUse = Invalid.make({
  issues: [{ path: [], code: "address_book.in_use" }],
});

const notRemote = Invalid.make({
  issues: [{ path: [], code: "address_book.not_remote" }],
});

const AdoptPayload = Schema.Struct({ bookId: Schema.String, input: AdoptInput });

export type Services =
  | CoreStore
  | IdGenerator
  | ContactsRepo
  | AddressBooksRepo
  | ContactsBackendRepo
  | RemoteAddressBook
  | SecretBox
  | AddressBookHealthRepo
  | AddressBookAnchors
  | AddressBookProbeJobs
  | Alerts
  | RecurringRepo
  | RecurringWakeups;

// Book ids are Uuid7; anything else is a book that does not exist (rule R2), never a 503.
const isAddressBookId = Schema.is(AddressBookId);

const checkBookId = (id: string): Effect.Effect<void, NotFound> =>
  isAddressBookId(id) ? Effect.void : Effect.fail(NotFound.make({ entity: "AddressBook", id }));

const getBook = Effect.fnUntraced(function* (workspaceId: WorkspaceId, id: string) {
  yield* checkBookId(id);
  return yield* AddressBooksRepo.use((repo) => repo.get(workspaceId, id));
});

const requireFields = Effect.fnUntraced(function* (input: AddressBookInput) {
  if (input.name === undefined) return yield* invalidAt(["name"], "request.malformed");
  if (input.kind === undefined) return yield* invalidAt(["kind"], "request.malformed");
  if (input.url === undefined) return yield* invalidAt(["url"], "request.malformed");
  return { name: input.name, kind: input.kind, url: input.url };
});

/** `undefined`: keep; `null`: remove; credentials: seal (outside the transaction). */
const sealedAuth = (workspaceId: WorkspaceId, bookId: string, input: AddressBookInput) =>
  input.credentials === undefined || input.credentials === null
    ? Effect.succeed(input.credentials)
    : sealCredentials(workspaceId, bookId, input.credentials);

/** What `create` fingerprints: the password only as its hash. */
const CreatePayload = Schema.Struct({
  name: Schema.String,
  kind: Schema.String,
  url: Schema.String,
  credentials: Schema.NullOr(Schema.Struct({ username: Schema.String, password: Schema.String })),
});

const createPayload = Effect.fnUntraced(function* (
  fields: { readonly name: string; readonly kind: string; readonly url: string },
  input: AddressBookInput,
) {
  const credentials = input.credentials ?? null;
  if (credentials === null) return { ...fields, credentials };
  const password = yield* sha256Hex(credentials.password);
  return { ...fields, credentials: { username: credentials.username, password } };
});

const newBookRow = (
  workspaceId: WorkspaceId,
  id: string,
  fields: Pick<AddressBookRow, "name" | "kind" | "url">,
  authCiphertext: string | null,
  now: string,
): AddressBookRow => ({
  id,
  workspaceId,
  revision: 1,
  ...fields,
  authCiphertext,
  ...HEALTHY,
  createdAt: now,
  updatedAt: now,
});

const HEALTHY = {
  health: "healthy",
  outageId: null,
  unstableSince: null,
  consecutiveFailures: 0,
  probeAttempt: 0,
  lastProbeAt: null,
  nextProbeAt: null,
} as const;

export const create = Effect.fn("AddressBooks.create")(function* <E extends OnClaimError = never>(
  caller: Caller,
  raw: AddressBookInput,
  opts?: RequestOptions<E>,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
  const input = yield* decodeInput(AddressBookInputSchema, raw);
  const fields = yield* requireFields(input);
  const payload = yield* createPayload(fields, input);
  const id = yield* newId(AddressBookId.make);
  // Sealed before the transaction; a replay discards this envelope with its unused id.
  const auth = yield* sealedAuth(workspaceId, id, input);
  const now = yield* nowIso;
  const repo = yield* AddressBooksRepo;
  return yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId },
      key: opts?.requestKey,
      onClaim: opts?.onClaim,
      method: "AddressBooks.create",
      payload: { schema: CreatePayload, value: payload },
      result: AddressBookViewSchema,
    },
    repo.insert(newBookRow(workspaceId, id, fields, auth ?? null, now)).pipe(
      Effect.map(toAddressBookView),
      Effect.catchTag("UniqueViolation", (v) => Effect.die(v)),
    ),
  );
});

/**
 * Patch of a book. Credentials never follow a changed URL or kind to another server: they are
 * dropped unless given anew, and health restarts for the new server.
 */
const editedBook = (
  current: AddressBookRow,
  input: AddressBookInput,
  auth: string | null | undefined,
  now: string,
): AddressBookRow => {
  const url = input.url ?? current.url;
  const kind = input.kind ?? current.kind;
  const moved = url !== current.url || kind !== current.kind;
  const edited: AddressBookRow = {
    ...current,
    name: input.name ?? current.name,
    kind,
    url,
    authCiphertext: auth === undefined ? current.authCiphertext : auth,
    updatedAt: now,
  };
  if (!moved) return edited;
  return { ...edited, ...HEALTHY, authCiphertext: auth ?? null };
};

const UpdateInput = Schema.Struct({
  ...AddressBookInputSchema.fields,
  expectedRevision: Schema.optional(Schema.Int),
});

export const update = Effect.fn("AddressBooks.update")(function* (
  caller: Caller,
  id: string,
  raw: AddressBookInput & { readonly expectedRevision?: number },
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
  const { expectedRevision, ...input } = yield* decodeInput(UpdateInput, raw);
  const repo = yield* AddressBooksRepo;
  if (expectedRevision === undefined) {
    const current = yield* getBook(workspaceId, id);
    return yield* Conflict.make({ reason: "revision_changed", currentRevision: current.revision });
  }
  yield* checkBookId(id);
  const auth = yield* sealedAuth(workspaceId, id, input);
  const now = yield* nowIso;
  const store = yield* CoreStore;
  const updated = yield* store.transaction(
    Effect.gen(function* () {
      const current = yield* repo.getForUpdate(workspaceId, id, expectedRevision);
      const next = editedBook(current, input, auth, now);
      return yield* repo
        .update(next, current.revision)
        .pipe(Effect.catchTag("UniqueViolation", (v) => Effect.die(v)));
    }),
  );
  return toAddressBookView(updated);
});

export const remove = Effect.fn("AddressBooks.remove")(function* (
  caller: Caller,
  id: string,
  expectedRevision: number,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
  yield* checkBookId(id);
  const repo = yield* AddressBooksRepo;
  const backend = yield* ContactsBackendRepo;
  const contacts = yield* ContactsRepo;
  const store = yield* CoreStore;
  yield* store.transaction(
    Effect.gen(function* () {
      yield* repo.getForUpdate(workspaceId, id, expectedRevision);
      const setting = yield* backend.get(workspaceId);
      if (setting.backend === "byo" && setting.addressBookId === id) return yield* inUse;
      if (yield* contacts.hasAnchors(workspaceId, id)) return yield* inUse;
      yield* repo.remove(workspaceId, id, expectedRevision);
    }),
  );
});

export const setBackend = Effect.fn("AddressBooks.setBackend")(function* (
  caller: Caller,
  raw: ContactsBackendSetting,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "contact.setBackend");
  const setting = yield* decodeInput(ContactsBackendSettingSchema, raw);
  const store = yield* CoreStore;
  const repo = yield* AddressBooksRepo;
  const backend = yield* ContactsBackendRepo;
  yield* store.transaction(
    Effect.gen(function* () {
      if (setting.backend === "byo") {
        yield* checkBookId(setting.addressBookId);
        yield* repo.lock(workspaceId, setting.addressBookId);
      }
      yield* backend.set(workspaceId, setting);
    }),
  );
  return setting;
});

const matchesCard = (card: Pick<BrowseCard, "fn" | "org" | "ico" | "emails">, folded: string) =>
  EffectArray.some(
    [card.fn, card.org, card.ico, ...card.emails],
    (value) => value !== null && EffectString.includes(folded)(foldText(value)),
  );

// Browse cursors: `o<offset>.<filter hash>`, an offset into the sorted, filtered listing.
const BROWSE_CURSOR = /^o([1-9][0-9]{0,8})\.([0-9a-f]{16})$/;

const browseWindow = Effect.fnUntraced(function* (
  q: { readonly cursor?: string; readonly limit?: number },
  filter: string,
) {
  const limit = q.limit ?? BROWSE_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1 || limit > BROWSE_PAGE_MAX) {
    return yield* invalidAt(["limit"], "request.malformed");
  }
  if (q.cursor === undefined) return { offset: 0, limit };
  const match = BROWSE_CURSOR.exec(q.cursor);
  if (match?.[1] === undefined || match[2] !== filter) {
    return yield* invalidAt(["cursor"], "page.cursor_mismatch");
  }
  return { offset: Number(match[1]), limit };
});

const byNameThenUid: Order.Order<RemoteCard> = Order.combine(
  Order.mapInput(Order.String, (card: RemoteCard) => card.fn),
  Order.mapInput(Order.String, (card: RemoteCard) => card.uid),
);

const toBrowseCard = (bookId: string, card: RemoteCard, contactId: ContactId | null) => ({
  bookId,
  uid: card.uid,
  uidSynthetic: card.uidSynthetic,
  href: card.href,
  etag: card.etag,
  fn: card.fn,
  org: card.org,
  emails: card.emails,
  ico: card.ico,
  contactId,
});

const matchingCards = (cards: ReadonlyArray<RemoteCard>, folded: string) =>
  EffectArray.sort(
    EffectArray.filter(cards, (card) => folded === "" || matchesCard(card, folded)),
    byNameThenUid,
  );

export const browse = Effect.fn("AddressBooks.browse")(function* (
  caller: Caller,
  bookId: string,
  q: { readonly text?: string; readonly cursor?: string; readonly limit?: number },
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "contact.read");
  const folded = q.text === undefined ? "" : foldText(q.text);
  const digest = yield* sha256Hex(folded);
  const filter = EffectString.slice(0, 16)(digest);
  const { offset, limit } = yield* browseWindow(q, filter);
  const book = yield* getBook(workspaceId, bookId);
  const connection = yield* connectionOf(book, "interactive");
  const cards = yield* RemoteAddressBook.use((remote) =>
    remote.list(workspaceId, bookId, connection),
  ).pipe(Effect.mapError(remoteFailure));
  const matching = matchingCards(cards, folded);
  const page = matching.slice(offset, offset + limit);
  const anchors = yield* ContactsRepo.use((repo) =>
    repo.anchorsOf(
      workspaceId,
      bookId,
      EffectArray.map(page, (card) => card.uid),
    ),
  );
  const byUid = new Map(EffectArray.map(anchors, (a) => [a.uid, a.id] as const));
  return {
    items: EffectArray.map(page, (card) => toBrowseCard(bookId, card, byUid.get(card.uid) ?? null)),
    nextCursor: matching.length > offset + limit ? `o${offset + limit}.${filter}` : null,
  };
});

export const adopt = Effect.fn("AddressBooks.adopt")(function* (
  caller: Caller,
  bookId: string,
  raw: AdoptInputType,
  opts?: RequestOptions,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "contact.write");
  const input = yield* decodeInput(AdoptInput, raw);
  if (input.ico !== undefined && input.ico !== null) yield* validateIco(input.ico, ["ico"]);
  const book = yield* getBook(workspaceId, bookId);
  // An adopted card needs no remote read: retries and re-adoptions work while it is down.
  const existing = yield* ContactsRepo.use((repo) =>
    repo.findByRemoteUid(workspaceId, bookId, input.uid),
  );
  const idempotent = (body: Effect.Effect<ContactRow, Conflict | StoreUnavailable, Services>) =>
    withIdempotency(
      {
        scope: { _tag: "Workspace", workspaceId },
        key: opts?.requestKey,
        onClaim: opts?.onClaim,
        method: "AddressBooks.adopt",
        payload: { schema: AdoptPayload, value: { bookId, input } },
        result: ContactViewSchema,
      },
      Effect.map(body, toContactView),
    );
  if (Option.isSome(existing)) return yield* idempotent(Effect.succeed(existing.value));
  // Otherwise read the card live here, before withIdempotency opens its transaction
  // (design §3-§4: no remote I/O inside one); only the insert runs in it.
  const card = yield* readCard(book, input.uid);
  return yield* idempotent(insertAnchor(caller, workspaceId, bookId, card, input));
});

/** Refreshes one anchor outside a caller (recurring issuance, design §4). */
export const refreshAnchor = Effect.fn("AddressBooks.refreshAnchor")(function* (
  workspaceId: WorkspaceId,
  contactId: ContactId,
  timeout: "interactive" | "workflow",
) {
  const row = yield* ContactsRepo.use((repo) => repo.get(workspaceId, contactId));
  if (row.remote === undefined) return yield* notRemote;
  const remote = row.remote;
  const book = yield* AddressBooksRepo.use((repo) => repo.get(workspaceId, remote.bookId));
  const fetch = yield* fetchAnchor(book, remote, timeout);
  const refreshed = yield* applyFetch(workspaceId, contactId, fetch);
  // A confirmed 404/410 pauses only the schedules billing this anchor (design §5).
  if (refreshed.outcome === "missing") {
    yield* markCardMissing(workspaceId, AddressBookId.make(remote.bookId), contactId);
  }
  return refreshed;
});

export const refresh = Effect.fn("AddressBooks.refresh")(function* (
  caller: Caller,
  contactId: ContactId,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "contact.write");
  return yield* refreshAnchor(workspaceId, contactId, "interactive");
});

export const list = Effect.fn("AddressBooks.list")(function* (caller: Caller) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
  const rows = yield* AddressBooksRepo.use((repo) => repo.list(workspaceId));
  return EffectArray.map(rows, toAddressBookView);
});

export const get = Effect.fn("AddressBooks.get")(function* (caller: Caller, id: string) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
  const row = yield* getBook(workspaceId, id);
  return toAddressBookView(row);
});

export const getBackend = Effect.fn("AddressBooks.getBackend")(function* (caller: Caller) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "contact.read");
  return yield* ContactsBackendRepo.use((repo) => repo.get(workspaceId));
});
