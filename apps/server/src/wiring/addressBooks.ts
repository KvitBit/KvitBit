/**
 * Wires the CardDAV client onto the shared `@kvitbit/domain/ports` `RemoteAddressBook` port
 * and maps boot-time `SecretBox` keyring errors onto runtime config errors.
 */

import * as Carddav from "@kvitbit/adapters/carddav";
import { RemoteAddressBook, SecretBox } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { BootRuntimeConfig, InvalidRuntimeConfig, toConfigError } from "../config-contract";
import { SecretBoxLive } from "./secretBox";

/** Shared `RemoteAddressBook` over the SSRF-pinned CardDAV client. */
export const bindRemoteAddressBook = (client: Carddav.CarddavClientService) =>
  RemoteAddressBook.of(client);

const RemoteAddressBookLive = BootRuntimeConfig.pipe(
  Effect.map((boot) =>
    bindRemoteAddressBook(Carddav.makeCarddavClient({ appOrigin: boot.appOrigin })),
  ),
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
