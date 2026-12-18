/**
 * Binds the CardDAV client onto the core BYO address book port and maps boot-time `SecretBox`
 * keyring errors onto runtime config errors.
 */

import * as Carddav from "@kvitbit/adapters/carddav";
import { AddressBooksModule, RemoteAddressBook } from "@kvitbit/core";
import { SecretBox } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { InvalidRuntimeConfig, loadValidatedAppOrigin, toConfigError } from "../config-contract";
import { SecretBoxLive } from "./secretBox";

const toCore = (error: Carddav.CarddavError) =>
  error._tag === "CarddavRefused"
    ? AddressBooksModule.RemoteRefused.make({ detail: error.detail })
    : AddressBooksModule.RemoteUnavailable.make({ reason: error.reason, detail: error.detail });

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

const RemoteAddressBookLive = loadValidatedAppOrigin.pipe(
  Effect.map((appOrigin) => bindRemoteAddressBook(Carddav.makeCarddavClient({ appOrigin }))),
  Layer.effect(RemoteAddressBook),
);

const CoreSecretBoxLive = SecretBoxLive.pipe(
  // An unparsable keyring fails boot as a config error, like every other secret.
  Layer.catchTag("SecretBoxKeyringError", (error) =>
    InvalidRuntimeConfig.make({ field: "KVITBIT_SECRETS_KEYS", reason: error.message }).pipe(
      toConfigError,
      Effect.fail,
      (failure) => Layer.effect(SecretBox, failure),
    ),
  ),
);

export const AddressBookPortsLive = Layer.mergeAll(RemoteAddressBookLive, CoreSecretBoxLive);
