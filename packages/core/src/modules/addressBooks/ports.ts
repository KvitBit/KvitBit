/**
 * Ports of the BYO address book (Track B, carddav-design §3-§5, §8). The shared port interfaces
 * and error classes live in `@kvitbit/domain/ports` so adapters, core and server wiring share a
 * single nominal contract with no adapter-local mirror types or error-remapping glue.
 */

export {
  AddressBookHealth,
  AddressBookKind,
  type BookConnection,
  type BookKind,
  type CarddavError,
  CarddavRefused,
  CarddavRefused as RemoteRefused,
  CarddavUnavailable,
  CarddavUnavailable as RemoteUnavailable,
  type CardFetch,
  type CardFetchResult,
  ContactsBackend,
  RemoteAddressBook,
  type RemoteBookConnection,
  type RemoteCard,
  type RemoteCardData,
  SecretBox,
  type SecretBoxAad,
  SecretBoxError,
  SecretBoxKeyringError,
  UnavailableReason,
} from "@kvitbit/domain/ports";
