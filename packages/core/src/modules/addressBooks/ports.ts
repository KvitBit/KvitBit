/**
 * Ports of the BYO address book (Track B, carddav-design §3-§5, §8). The shared port interfaces
 * and error classes live in `@kvitbit/domain/ports` so adapters, core and server wiring share a
 * single nominal contract with no adapter-local mirror types or error-remapping glue.
 */

export {
  AddressBookHealth,
  AddressBookKind,
  CarddavRefused as RemoteRefused,
  CarddavUnavailable as RemoteUnavailable,
  type CardFetch,
  ContactsBackend,
  RemoteAddressBook,
  type RemoteBookConnection,
  type RemoteCard,
  SecretBox,
  type SecretBoxAad,
  SecretBoxError,
} from "@kvitbit/domain/ports";
