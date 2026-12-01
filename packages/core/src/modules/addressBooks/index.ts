/** BYO address book module (carddav-design §2-§6, §8). */
export type { AddressBookHealthPatch, AddressBookHealthRow } from "./healthRepo";
export { AddressBookHealthRepo } from "./healthRepo";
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
export * from "./ports";
export {
  AddressBooksRepo,
  AddressBooksRepoMemory,
  AddressBooksTable,
  ContactsBackendRepo,
  ContactsBackendRepoMemory,
} from "./repo";
export type { RefreshOutcome } from "./service";
export { AddressBooks } from "./service";
