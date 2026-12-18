/**
 * CardDAV projection adapter over `DavContactsRepo` (design section 7): maps persisted contact
 * rows to vCard payloads and strong revision ETags without embedding SQL in `http/dav/`.
 */
import type { VCardContact } from "@kvitbit/adapters/vcard";
import type { ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type {
  DavCardEtagRow,
  DavCardRow,
  DavContactsRepo,
} from "../../persistence/repos/davContacts";

export type CardEtag = DavCardEtagRow;

export interface DavCard {
  readonly id: string;
  readonly revision: number;
  readonly vcard: VCardContact;
}

/** The strong entity tag of a card: its Contact revision. */
export const cardEtag = (revision: number): string => `"${revision}"`;

const toCard = (row: DavCardRow): DavCard => ({
  id: row.id,
  revision: row.revision,
  vcard: {
    uid: `urn:uuid:${row.id}`,
    name: row.name,
    organization: row.ico === null && row.dic === null && row.legal_form === null ? null : row.name,
    street: row.street,
    city: row.city,
    postalCode: row.postal_code,
    country: row.country,
    emails: row.billing_emails ?? [],
    phone: row.phone,
    note: row.note,
    revision: row.rev,
    ico: row.ico,
    dic: row.dic,
    legalForm: row.legal_form,
    roles: row.roles ?? [],
    extra: [],
  },
});

export const makeDavStore = (repo: DavContactsRepo) => ({
  bookName: repo.bookName,
  ctag: repo.ctag,
  etags: repo.etags,
  cards: (workspaceId: WorkspaceId, ids: ReadonlyArray<ContactId>) =>
    Effect.map(repo.cards(workspaceId, ids), Arr.map(toCard)),
});

export type DavStore = ReturnType<typeof makeDavStore>;
