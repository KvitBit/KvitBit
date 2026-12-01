/**
 * `AddressBooks` on CoreStore and the module's repositories. Manage and the backend switch
 * take `workspace.settings` (owner and admin); browse takes `contact.read`, adopt and refresh
 * `contact.write`. Remote reads and credential sealing run before any transaction.
 */
import type { Caller, ContactId, RequestOptions, WorkspaceId } from "@kvitbit/domain/contract";
import { Conflict, Invalid } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { authorizeInWorkspace } from "../../policy/Policy";
import { withIdempotency } from "../../shared/idempotency";
import { type IdGenerator, newId } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { decodeInput, foldText, invalidAt } from "../contacts/input";
import { ContactViewSchema, toContactView } from "../contacts/model";
import { ContactsRepo } from "../contacts/repo";
import { validateIco } from "../workspaces/registry";
import { applyFetch, fetchAnchor, insertAnchor, nowIso, readCard } from "./anchors";
import type {
  AddressBookInput,
  AddressBookRow,
  AdoptInput as AdoptInputType,
  BrowseCard,
  ContactsBackendSetting,
} from "./model";
import {
  AddressBookInput as AddressBookInputSchema,
  AdoptInput,
  ContactsBackendSetting as ContactsBackendSettingSchema,
  toAddressBookView,
} from "./model";
import { RemoteAddressBook, type SecretBox } from "./ports";
import { connectionOf, remoteFailure, sealCredentials } from "./remote";
import { AddressBooksRepo, ContactsBackendRepo } from "./repo";

const BROWSE_PAGE_SIZE = 50;
const BROWSE_PAGE_MAX = 100;

const inUse = Invalid.make({
  issues: [{ path: [], code: "request.malformed", params: { reason: "in_use" } }],
});

const notRemote = Invalid.make({
  issues: [{ path: [], code: "request.malformed", params: { reason: "not_remote" } }],
});

const AdoptPayload = Schema.Struct({ bookId: Schema.String, input: AdoptInput });

export type Services =
  | CoreStore
  | IdGenerator
  | ContactsRepo
  | AddressBooksRepo
  | ContactsBackendRepo
  | RemoteAddressBook
  | SecretBox;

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

export const create = Effect.fn("AddressBooks.create")(function* (
  caller: Caller,
  raw: AddressBookInput,
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
  const input = yield* decodeInput(AddressBookInputSchema, raw);
  const fields = yield* requireFields(input);
  const id = yield* newId();
  const auth = yield* sealedAuth(workspaceId, id, input);
  const now = yield* nowIso;
  const repo = yield* AddressBooksRepo;
  const row: AddressBookRow = {
    id,
    workspaceId,
    revision: 1,
    ...fields,
    authCiphertext: auth ?? null,
    health: "healthy",
    outageId: null,
    unstableSince: null,
    consecutiveFailures: 0,
    probeAttempt: 0,
    lastProbeAt: null,
    nextProbeAt: null,
    createdAt: now,
    updatedAt: now,
  };
  const store = yield* CoreStore;
  const inserted = yield* store.transaction(
    repo.insert(row).pipe(Effect.catchTag("UniqueViolation", (v) => Effect.die(v))),
  );
  return toAddressBookView(inserted);
});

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
    const current = yield* repo.get(workspaceId, id);
    return yield* Conflict.make({ reason: "revision_changed", currentRevision: current.revision });
  }
  const auth = yield* sealedAuth(workspaceId, id, input);
  const now = yield* nowIso;
  const store = yield* CoreStore;
  const updated = yield* store.transaction(
    Effect.gen(function* () {
      const current = yield* repo.getForUpdate(workspaceId, id, expectedRevision);
      const next: AddressBookRow = {
        ...current,
        name: input.name ?? current.name,
        kind: input.kind ?? current.kind,
        url: input.url ?? current.url,
        authCiphertext: auth === undefined ? current.authCiphertext : auth,
        updatedAt: now,
      };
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
  const { workspaceId } = yield* authorizeInWorkspace(caller, "workspace.settings");
  const setting = yield* decodeInput(ContactsBackendSettingSchema, raw);
  const store = yield* CoreStore;
  const repo = yield* AddressBooksRepo;
  const backend = yield* ContactsBackendRepo;
  yield* store.transaction(
    Effect.gen(function* () {
      if (setting.backend === "byo") yield* repo.lock(workspaceId, setting.addressBookId);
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

// Browse cursors are offsets into the filtered listing: `o<offset>`.
const BROWSE_CURSOR = /^o([1-9][0-9]{0,8})$/;

const browseWindow = Effect.fnUntraced(function* (q: {
  readonly cursor?: string;
  readonly limit?: number;
}) {
  const limit = q.limit ?? BROWSE_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1 || limit > BROWSE_PAGE_MAX) {
    return yield* invalidAt(["limit"], "request.malformed");
  }
  if (q.cursor === undefined) return { offset: 0, limit };
  const match = BROWSE_CURSOR.exec(q.cursor);
  if (match?.[1] === undefined) return yield* invalidAt(["cursor"], "page.cursor_mismatch");
  return { offset: Number(match[1]), limit };
});

export const browse = Effect.fn("AddressBooks.browse")(function* (
  caller: Caller,
  bookId: string,
  q: { readonly text?: string; readonly cursor?: string; readonly limit?: number },
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "contact.read");
  const { offset, limit } = yield* browseWindow(q);
  const book = yield* AddressBooksRepo.use((repo) => repo.get(workspaceId, bookId));
  const connection = yield* connectionOf(book, "interactive");
  const cards = yield* RemoteAddressBook.use((remote) =>
    remote.list(workspaceId, bookId, connection),
  ).pipe(Effect.mapError(remoteFailure));
  const folded = q.text === undefined ? "" : foldText(q.text);
  const matching = EffectArray.filter(cards, (card) => folded === "" || matchesCard(card, folded));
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
    items: EffectArray.map(page, (card) => ({
      bookId,
      uid: card.uid,
      uidSynthetic: card.uidSynthetic,
      href: card.href,
      etag: card.etag,
      fn: card.fn,
      org: card.org,
      emails: card.emails,
      ico: card.ico,
      contactId: byUid.get(card.uid) ?? null,
    })),
    nextCursor: matching.length > offset + limit ? `o${offset + limit}` : null,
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
  const book = yield* AddressBooksRepo.use((repo) => repo.get(workspaceId, bookId));
  // Live read before the idempotent transaction (design §4: no remote I/O inside one).
  const card = yield* readCard(book, input.uid);
  return yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId },
      key: opts?.requestKey,
      method: "AddressBooks.adopt",
      payload: { schema: AdoptPayload, value: { bookId, input } },
      result: ContactViewSchema,
    },
    Effect.map(insertAnchor(caller, workspaceId, bookId, card, input), toContactView),
  );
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
  return yield* applyFetch(workspaceId, contactId, fetch);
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
  const row = yield* AddressBooksRepo.use((repo) => repo.get(workspaceId, id));
  return toAddressBookView(row);
});

export const getBackend = Effect.fn("AddressBooks.getBackend")(function* (caller: Caller) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "contact.read");
  return yield* ContactsBackendRepo.use((repo) => repo.get(workspaceId));
});
