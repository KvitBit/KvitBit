/**
 * Binds the CardDAV client and secret box adapters onto the core BYO address book ports. The
 * adapters keep their own error classes (adapters do not depend on core); this maps them.
 */

import { logAlertSink } from "@kvitbit/adapters/alerts";
import * as Carddav from "@kvitbit/adapters/carddav";
import * as Crypto from "@kvitbit/adapters/crypto";
import { AddressBooksModule, AlertSink, RemoteAddressBook, SecretBox } from "@kvitbit/core";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { InvalidRuntimeConfig, loadValidatedAppOrigin, toConfigError } from "../config-contract";
import { SecretBoxLive } from "./secretBox";

const toCore = (error: Carddav.CarddavError) =>
  error._tag === "CarddavRefused"
    ? AddressBooksModule.RemoteRefused.make({ detail: error.detail })
    : AddressBooksModule.RemoteUnavailable.make({ reason: error.reason, detail: error.detail });

const toCoreSecret = (error: Crypto.SecretBoxError) =>
  AddressBooksModule.SecretBoxError.make({ reason: error.reason });

/** Core `RemoteAddressBook` over the SSRF-pinned CardDAV client. */
export const bindRemoteAddressBook = (client: Carddav.CarddavClientShape) =>
  RemoteAddressBook.of({
    probe: Effect.fn("RemoteAddressBook.probe")((book) =>
      Effect.mapError(client.probe(book), toCore),
    ),
    list: Effect.fn("RemoteAddressBook.list")((workspaceId, bookId, book) =>
      Effect.mapError(client.list(workspaceId, bookId, book), toCore),
    ),
    fetchCard: Effect.fn("RemoteAddressBook.fetchCard")((book, ref) =>
      Effect.mapError(client.fetchCard(book, ref), toCore),
    ),
  });

const RemoteAddressBookLive = Layer.effect(
  RemoteAddressBook,
  Effect.map(loadValidatedAppOrigin, (appOrigin) =>
    bindRemoteAddressBook(Carddav.makeCarddavClient({ appOrigin })),
  ),
);

const CoreSecretBoxLive = Layer.effect(
  SecretBox,
  Effect.gen(function* () {
    const box = yield* Crypto.SecretBox;
    return SecretBox.of({
      seal: Effect.fn("SecretBox.seal")((aad, plaintext) =>
        Effect.mapError(box.seal(aad, plaintext), toCoreSecret),
      ),
      open: Effect.fn("SecretBox.open")((aad, envelope) =>
        Effect.mapError(box.open(aad, envelope), toCoreSecret),
      ),
    });
  }),
).pipe(
  Layer.provide(SecretBoxLive),
  // An unparsable keyring fails boot as a config error, like every other secret.
  Layer.catchTag("SecretBoxKeyringError", (error) =>
    InvalidRuntimeConfig.make({ field: "KVITBIT_SECRETS_KEYS", reason: error.message }).pipe(
      toConfigError,
      Effect.fail,
      (failure) => Layer.effect(SecretBox, failure),
    ),
  ),
);

/** Health alerts go to the structured log until ADR-0009's `Alerts.emit` lands. */
const AlertSinkLive = Layer.succeed(AlertSink, logAlertSink);

export const AddressBookPortsLive = Layer.mergeAll(
  RemoteAddressBookLive,
  CoreSecretBoxLive,
  AlertSinkLive,
);
