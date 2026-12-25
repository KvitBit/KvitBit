/**
 * Remote-side helpers of the address book module: opening sealed credentials into a
 * `RemoteBookConnection`, mapping remote failures onto the core errors, and turning a remote
 * card into anchor particulars. Nothing here runs inside a `CoreStore.transaction`.
 */
import type { WorkspaceId } from "@kvitbit/domain/contract";
import { Invalid, Unavailable } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import type { ContactRow } from "../contacts/model";
import type { AddressBookRow, BasicCredentials } from "./model";
import { BasicCredentials as BasicCredentialsSchema } from "./model";
import type { RemoteBookConnection, RemoteCard, RemoteRefused, RemoteUnavailable } from "./ports";
import { SecretBox } from "./ports";

const CredentialsJson = Schema.fromJsonString(BasicCredentialsSchema);
const encodeCredentials = Schema.encodeEffect(CredentialsJson);
const decodeCredentials = Schema.decodeEffect(CredentialsJson);

const addressBookUnavailable = Unavailable.make({ dependency: "address_book" });
const unavailableAfter =
  (message: string) =>
  <D>(detail: D) =>
    Effect.logWarning(message, detail).pipe(Effect.andThen(Effect.fail(addressBookUnavailable)));

/** Seals `{username, password}` for one book (AAD `workspaceId|bookId`). */
export const sealCredentials = Effect.fn("AddressBooks.sealCredentials")(function* (
  workspaceId: WorkspaceId,
  bookId: string,
  credentials: BasicCredentials,
) {
  const box = yield* SecretBox;
  const json = yield* encodeCredentials(credentials).pipe(Effect.orDie);
  return yield* box
    .seal({ workspaceId, bookId }, Redacted.make(json))
    .pipe(Effect.catch(unavailableAfter("Address book credentials did not seal")));
});

/** The connection of a stored book; a credential that does not open is `Unavailable`. */
export const connectionOf = Effect.fn("AddressBooks.connectionOf")(function* (
  book: Pick<AddressBookRow, "workspaceId" | "id" | "kind" | "url" | "authCiphertext">,
  timeout: RemoteBookConnection["timeout"],
) {
  if (book.authCiphertext === null) {
    return { kind: book.kind, url: book.url, basic: null, timeout } satisfies RemoteBookConnection;
  }
  const box = yield* SecretBox;
  const opened = yield* box
    .open({ workspaceId: book.workspaceId, bookId: book.id }, book.authCiphertext)
    .pipe(Effect.catch(unavailableAfter("Address book credentials did not open")));
  const { username, password } = yield* opened.pipe(
    Redacted.value,
    decodeCredentials,
    // Log only the tag: the decode failure can quote the opened plaintext.
    Effect.catch((error) =>
      unavailableAfter("Address book credentials did not decode")({ failure: error._tag }),
    ),
  );
  return {
    kind: book.kind,
    url: book.url,
    basic: { username, password: Redacted.make(password) },
    timeout,
  } satisfies RemoteBookConnection;
});

/** A refused URL is the caller's input; anything else is a transient remote failure. */
export const remoteFailure = (error: RemoteUnavailable | RemoteRefused): Invalid | Unavailable =>
  error._tag === "CarddavRefused"
    ? Invalid.make({
        issues: [{ path: ["url"], code: "address_book.url_refused" }],
      })
    : addressBookUnavailable;

const COUNTRY_CODE = /^[A-Z]{2}$/;

const nonEmpty = (value: string | null): string | null =>
  value === null || EffectString.trim(value) === "" ? null : EffectString.trim(value);

/** The particulars an anchor takes from its card (carddav-design §2): name, address, phone, note. */
export const cardParticulars = ({
  card,
  fallbackCountry,
}: {
  readonly card: RemoteCard;
  readonly fallbackCountry: string;
}): Pick<ContactRow, "name" | "address" | "phone" | "note"> => {
  const address = card.address;
  const country = address?.country ?? null;
  return {
    name: nonEmpty(card.org) ?? nonEmpty(card.fn) ?? EffectString.trim(card.uid),
    address: {
      street: nonEmpty(address?.street ?? null),
      city: nonEmpty(address?.city ?? null),
      postalCode: nonEmpty(address?.postalCode ?? null),
      country: country !== null && COUNTRY_CODE.test(country) ? country : fallbackCountry,
    },
    phone: nonEmpty(card.phone),
    note: nonEmpty(card.note),
  };
};
