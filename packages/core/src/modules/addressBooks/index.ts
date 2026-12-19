/** BYO address book module (carddav-design §2-§6, §8). */

export { applyFetch, fetchAnchor } from "./anchors";
export { AddressBookAnchorsLive } from "./anchorsLive";
export type { AddressBookHealthPatch, AddressBookHealthRow } from "./healthRepo";
export { AddressBookHealthRepo } from "./healthRepo";
export { AddressBookHealthRepoLive } from "./healthRepoLive";
export { AddressBookProbeJobs, type ProbeWake } from "./jobs";
export { AddressBooksLive, makeAddressBooks } from "./layer";
export { refreshAnchor } from "./live";
export type {
  AddressBookInput,
  AddressBookRow,
  AddressBookView,
  AdoptInput,
  BasicCredentials,
  BrowseCard,
  ContactsBackendSetting,
} from "./model";
export {
  AddressBookInput as AddressBookInputSchema,
  AddressBookRowSchema,
  AddressBookViewSchema,
  AdoptInput as AdoptInputSchema,
  BrowseCardSchema,
  ContactsBackendSetting as ContactsBackendSettingSchema,
  toAddressBookView,
} from "./model";
export type {
  CardFetch,
  RemoteBookConnection,
  RemoteCard,
  SecretBoxAad,
} from "./ports";
export {
  AddressBookHealth,
  AddressBookKind,
  ContactsBackend,
  RemoteAddressBook,
  RemoteRefused,
  RemoteUnavailable,
  SecretBox,
  SecretBoxError,
} from "./ports";
export { AddressBooksRepo, AddressBooksTable, ContactsBackendRepo } from "./repo";
export type { RefreshOutcome } from "./service";
export { AddressBooks } from "./service";
