/**
 * Placeholder BYO address book ports until the CardDAV client and secret box adapters are
 * wired: every remote call is `RemoteUnavailable` and no credential seals, so creating a book
 * with credentials or reaching a remote is `Unavailable{address_book}`.
 */
import { AddressBooksModule, RemoteAddressBook, SecretBox } from "@kvitbit/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const unconfigured = AddressBooksModule.RemoteUnavailable.make({
  reason: "network",
  detail: "not configured",
});
const noKey = AddressBooksModule.SecretBoxError.make({ reason: "no_key" });

export const AddressBookPortsUnconfigured: Layer.Layer<RemoteAddressBook | SecretBox> = Layer.merge(
  Layer.succeed(
    RemoteAddressBook,
    RemoteAddressBook.of({
      probe: Effect.fn("RemoteAddressBook.probe")(() => Effect.fail(unconfigured)),
      list: Effect.fn("RemoteAddressBook.list")(() => Effect.fail(unconfigured)),
      fetchCard: Effect.fn("RemoteAddressBook.fetchCard")(() => Effect.fail(unconfigured)),
    }),
  ),
  Layer.succeed(
    SecretBox,
    SecretBox.of({
      seal: Effect.fn("SecretBox.seal")(() => Effect.fail(noKey)),
      open: Effect.fn("SecretBox.open")(() => Effect.fail(noKey)),
    }),
  ),
);
