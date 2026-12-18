/**
 * Contact rows and save input (core-ports 4.2). The concrete `ContactInput`, `ContactView`, and
 * `ContactAddress` schemas live in `@kvitbit/domain/contract` and are re-exported here under their
 * core names. VAT-payer status is never inferred from a DIČ, so the view carries no VAT-payer flag.
 */
import {
  ContactAddress,
  type ContactDefaults,
  ContactId as ContactIdSchema,
  type ContactRole,
  ContactRole as ContactRoleSchema,
  ContactInput as ContactSaveFields,
  ContactView as ContactViewSchema,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";

export { ContactAddress, ContactSaveFields, ContactViewSchema };
export type ContactViewData = ContactViewSchema;

const OptionalText = Schema.NullOr(Schema.String);
/** A trimmed, non-empty name. */
const Name = Schema.Trimmed.pipe(Schema.check(Schema.isMinLength(1)));
const Email = Schema.String.pipe(Schema.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)));

/** Particulars and overrides, as stored and as echoed by the view. */
const ContactFields = {
  roles: Schema.NonEmptyArray(ContactRoleSchema),
  name: Name,
  ico: OptionalText,
  /** DIČ (VAT ID) as given; never read as proof of VAT-payer status. */
  dic: OptionalText,
  legalForm: OptionalText,
  address: ContactAddress,
  billingEmails: Schema.Array(Email),
  phone: OptionalText,
  note: OptionalText,
  defaults: ContactViewSchema.fields.defaults,
  /** When particulars were last taken from the company registry (`fromIco`). */
  registryFetchedAt: OptionalText,
};

/**
 * The link of a BYO anchor to its remote card (carddav-design §2). Absent on built-in Contacts.
 * Refresh writes these and the particulars without bumping `revision` (design §4).
 */
export const ContactRemote = Schema.Struct({
  bookId: Schema.String,
  /** vCard UID, or `sha256(FN|first EMAIL|ORG)` when `uidSynthetic`. */
  uid: Schema.String,
  uidSynthetic: Schema.Boolean,
  href: Schema.String,
  etag: OptionalText,
  /** When the particulars were last confirmed against the remote card. */
  particularsAt: OptionalText,
  /** Set on a confirmed 404/410; the anchor stays (issued documents reference it). */
  missingAt: OptionalText,
});
export type ContactRemote = typeof ContactRemote.Type;

export const ContactRowSchema = Schema.Struct({
  id: ContactIdSchema,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  ...ContactFields,
  remote: Schema.optionalKey(ContactRemote),
  archivedAt: OptionalText,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ContactRow = typeof ContactRowSchema.Type;

export const toContactView = (row: ContactRow): ContactViewData => {
  const view: ContactViewData = {
    id: row.id,
    roles: row.roles,
    name: row.name,
    ico: row.ico,
    dic: row.dic,
    legalForm: row.legalForm,
    address: row.address,
    billingEmails: row.billingEmails,
    phone: row.phone,
    note: row.note,
    defaults: row.defaults,
    registryFetchedAt: row.registryFetchedAt,
    archived: row.archivedAt !== null,
    revision: row.revision,
  };
  if (row.remote === undefined) return view;
  const { bookId, uid, uidSynthetic, particularsAt, missingAt } = row.remote;
  return { ...view, remote: { bookId, uid, uidSynthetic, particularsAt, missingAt } };
};

/** The whole `save` input, decoded strictly (unknown fields are Invalid). */
export const ContactSaveInput = Schema.Struct({
  ...ContactSaveFields.fields,
  id: Schema.optional(ContactIdSchema),
  expectedRevision: Schema.optional(Schema.Int),
});

/** What `save` fingerprints for its request key (rule C3). */
export const ContactSavePayload = Schema.Struct({
  fields: ContactSaveFields,
  id: Schema.optional(ContactIdSchema),
  expectedRevision: Schema.optional(Schema.Int),
});

/** Roles without duplicates, in first-seen order. */
export const uniqueRoles = (
  roles: ReadonlyArray<ContactRole>,
): readonly [ContactRole, ...Array<ContactRole>] => {
  const [first, ...rest] = [...new Set(roles)];
  return first === undefined ? ["customer"] : [first, ...rest];
};

/** `reminderPolicy` absent behaves as inherit (core-ports 4.2); it is stored explicitly. */
export const normalizeDefaults = (defaults: ContactDefaults | undefined): ContactDefaults => ({
  ...defaults,
  reminderPolicy: defaults?.reminderPolicy ?? { mode: "inherit" },
});
