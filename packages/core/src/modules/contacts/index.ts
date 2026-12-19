/** Contacts module (core-ports 4.2). The parent wires `ContactsLive` into the core composition. */

export type { ContactsImpl } from "./live";
export { CONTACT_PAGE_MAX, CONTACT_PAGE_SIZE, ContactsLive, makeContacts } from "./live";
export type {
  ContactAddress,
  ContactRow,
  ContactSaveFields,
  ContactViewData,
} from "./model";
export {
  ContactRowSchema,
  ContactSaveFields as ContactSaveFieldsSchema,
  ContactViewSchema,
  toContactView,
} from "./model";
export type { ContactSearch } from "./repo";
export { CONTACTS_ACTIVE_ICO_UNIQUE, ContactsRepo, ContactsTable } from "./repo";
export { ContactSeriesLookup } from "./series";
export type { ContactForDocument, ContactPartySnapshot } from "./snapshots";
export { ContactSnapshots, ContactSnapshotsLive, toContactForDocument } from "./snapshots";
