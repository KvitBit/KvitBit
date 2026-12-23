/**
 * `AddressBooks`: BYO address book management (owner/admin, `workspace.settings`), the
 * Workspace's contacts backend switch, and the anchor flows of carddav-design §3-§4: browse
 * (`contact.read`, creates no rows), adopt and refresh (`contact.write`). Remote reads run
 * outside every `CoreStore.transaction`.
 */
import type {
  Caller,
  Conflict,
  ContactId,
  Forbidden,
  Invalid,
  NotFound,
  OnClaimError,
  Page,
  RequestOptions,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { ContactViewData } from "../contacts/model";
import type {
  AddressBookInput,
  AddressBookView,
  AdoptInput,
  BrowseCard,
  ContactsBackendSetting,
} from "./model";

/** Outcome of a refresh: which branch of design §4 ran. */
export type RefreshOutcome = "updated" | "not_modified" | "missing";

export class AddressBooks extends Context.Service<
  AddressBooks,
  {
    readonly list: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<AddressBookView>, Forbidden | Unavailable>;
    readonly get: (
      caller: Caller,
      id: string,
    ) => Effect.Effect<AddressBookView, NotFound | Forbidden | Unavailable>;
    /** `name`, `kind` and `url` are required. Credentials are sealed, never returned. */
    readonly create: <E extends OnClaimError = never>(
      caller: Caller,
      input: AddressBookInput,
      opts?: RequestOptions<E>,
    ) => Effect.Effect<AddressBookView, Invalid | Conflict | Forbidden | Unavailable | E>;
    readonly update: (
      caller: Caller,
      id: string,
      input: AddressBookInput & { readonly expectedRevision?: number },
    ) => Effect.Effect<AddressBookView, Invalid | NotFound | Conflict | Forbidden | Unavailable>;
    /** Refused (`Invalid`, `params.reason: "in_use"`) while the backend or an anchor uses it. */
    readonly remove: (
      caller: Caller,
      id: string,
      expectedRevision: number,
    ) => Effect.Effect<void, Invalid | NotFound | Conflict | Forbidden | Unavailable>;
    readonly getBackend: (
      caller: Caller,
    ) => Effect.Effect<ContactsBackendSetting, Forbidden | Unavailable>;
    readonly setBackend: (
      caller: Caller,
      setting: ContactsBackendSetting,
    ) => Effect.Effect<ContactsBackendSetting, Invalid | NotFound | Forbidden | Unavailable>;
    /** Cards of the book matching `text`, each with its anchor's id or null. */
    readonly browse: (
      caller: Caller,
      bookId: string,
      q: { readonly text?: string; readonly cursor?: string; readonly limit?: number },
    ) => Effect.Effect<Page<BrowseCard>, Invalid | NotFound | Forbidden | Unavailable>;
    /** The anchor of the card, created on first adoption (idempotent per card). */
    readonly adopt: (
      caller: Caller,
      bookId: string,
      input: AdoptInput,
      opts?: RequestOptions,
    ) => Effect.Effect<ContactViewData, Invalid | NotFound | Conflict | Forbidden | Unavailable>;
    /** Re-reads the anchor's card; never bumps the Contact's revision. */
    readonly refresh: (
      caller: Caller,
      contactId: ContactId,
    ) => Effect.Effect<
      { readonly outcome: RefreshOutcome; readonly contact: ContactViewData },
      Invalid | NotFound | Forbidden | Unavailable
    >;
  }
>()("@kvitbit/core/modules/addressBooks/service/AddressBooks") {}
