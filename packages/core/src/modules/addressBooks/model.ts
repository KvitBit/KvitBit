/**
 * BYO address book rows, their view and the manage input (carddav-design §8). Credentials are
 * sealed by `SecretBox` into `authCiphertext` (AAD `workspaceId|bookId`) and never leave the
 * core: the view says only whether there are any.
 */
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import { AddressBookHealth, AddressBookKind } from "./ports";

const OptionalText = Schema.NullOr(Schema.String);
const Name = Schema.Trimmed.pipe(
  Schema.check(Schema.isMinLength(1)),
  Schema.check(Schema.isMaxLength(200)),
);
const Url = Schema.String.pipe(
  // No userinfo: credentials go in `credentials`, sealed, never in the URL.
  Schema.check(Schema.isPattern(/^https:\/\/[^\s/@]+(\/\S*)?$/)),
  Schema.check(Schema.isMaxLength(2048)),
);

/** Health state machine fields (design §5); written only through `AddressBookHealthRepo`. */
export const AddressBookHealthFields = {
  health: AddressBookHealth,
  outageId: OptionalText,
  unstableSince: OptionalText,
  consecutiveFailures: Schema.Int,
  probeAttempt: Schema.Int,
  lastProbeAt: OptionalText,
  nextProbeAt: OptionalText,
};

export const AddressBookRowSchema = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  name: Schema.String,
  kind: AddressBookKind,
  url: Schema.String,
  /** `SecretBox` envelope of `{"username","password"}`, or null for an unauthenticated book. */
  authCiphertext: OptionalText,
  ...AddressBookHealthFields,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type AddressBookRow = typeof AddressBookRowSchema.Type;

export const AddressBookViewSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: AddressBookKind,
  url: Schema.String,
  hasCredentials: Schema.Boolean,
  health: AddressBookHealth,
  unstableSince: OptionalText,
  lastProbeAt: OptionalText,
  revision: Schema.Int,
});
export type AddressBookView = typeof AddressBookViewSchema.Type;

export const toAddressBookView = (row: AddressBookRow): AddressBookView => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  url: row.url,
  hasCredentials: row.authCiphertext !== null,
  health: row.health,
  unstableSince: row.unstableSince,
  lastProbeAt: row.lastProbeAt,
  revision: row.revision,
});

export const BasicCredentials = Schema.Struct({
  username: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(512)),
  ),
  password: Schema.String.pipe(Schema.check(Schema.isMaxLength(4096))),
});
export type BasicCredentials = typeof BasicCredentials.Type;

/**
 * `create` takes every field but `credentials` (absent = none); `update` patches: an absent
 * field keeps its value, `credentials: null` removes them.
 */
export const AddressBookInput = Schema.Struct({
  name: Schema.optional(Name),
  kind: Schema.optional(AddressBookKind),
  url: Schema.optional(Url),
  credentials: BasicCredentials.pipe(Schema.NullOr, Schema.optional),
});
export type AddressBookInput = typeof AddressBookInput.Type;

/** Which contacts store a Workspace uses (design §1); mixed mode is out of v1. */
export const ContactsBackendSetting = Schema.Union([
  Schema.Struct({ backend: Schema.Literal("builtin") }),
  Schema.Struct({ backend: Schema.Literal("byo"), addressBookId: Schema.String }),
]);
export type ContactsBackendSetting = typeof ContactsBackendSetting.Type;

/** One card of a browse page; `contactId` is the anchor's, or null when not adopted. */
export const BrowseCardSchema = Schema.Struct({
  bookId: Schema.String,
  uid: Schema.String,
  uidSynthetic: Schema.Boolean,
  href: Schema.String,
  etag: OptionalText,
  fn: Schema.String,
  org: OptionalText,
  emails: Schema.Array(Schema.String),
  ico: OptionalText,
  contactId: Schema.NullOr(Schema.String),
});
export type BrowseCard = typeof BrowseCardSchema.Type;

/** Billing fields `adopt` may seed (they win over the card's `X-KVITBIT-*`). */
export const AdoptInput = Schema.Struct({
  uid: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  ico: Schema.optional(OptionalText),
  dic: Schema.optional(OptionalText),
  legalForm: Schema.optional(OptionalText),
  roles: Schema.Literals(["customer", "supplier"]).pipe(Schema.NonEmptyArray, Schema.optional),
});
export type AdoptInput = typeof AdoptInput.Type;
