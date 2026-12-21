/**
 * BYO address books, the contacts backend switch, browse, adopt and refresh
 * (http-mcp-contracts section 3.5.4a). Wire schemas mirror `@kvitbit/core` addressBooks/model;
 * credentials are write-only and appear in no response.
 */

import { AddressBookId, ContactId, ContactView, Page } from "@kvitbit/domain/contract";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Schema from "effect/Schema";
import { RevisionedEdgeErrors } from "../edge-errors";
import {
  ConflictHttpError,
  InvalidHttpError,
  NotFoundHttpError,
  UnavailableHttpError,
} from "../error-envelope";
import {
  Created,
  IdempotencyHeaders,
  IfMatchHeaders,
  NoContent,
  PageQueryFields,
  Revisioned,
} from "../http";
import { Authentication, EdgeGuard, WorkspaceMember } from "../security";
import { WorkspaceParams } from "./shared";

const OptionalText = Schema.NullOr(Schema.String);

export const AddressBookKind = Schema.Literals(["carddav", "vcf_url"]);
export const AddressBookHealth = Schema.Literals(["healthy", "unstable", "damaged"]);

export const AddressBookView = Schema.Struct({
  id: AddressBookId,
  name: Schema.String,
  kind: AddressBookKind,
  url: Schema.String,
  hasCredentials: Schema.Boolean,
  health: AddressBookHealth,
  unstableSince: OptionalText,
  lastProbeAt: OptionalText,
  revision: Schema.Int,
});
export type AddressBookView = typeof AddressBookView.Type;

const BasicCredentials = Schema.Struct({
  username: Schema.String.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(512)),
  ),
  password: Schema.String.pipe(Schema.check(Schema.isMaxLength(4096))),
});

/** Create takes `name`, `kind`, `url`; update patches, `credentials: null` removes them. */
export const AddressBookInput = Schema.Struct({
  name: Schema.optional(
    Schema.Trimmed.pipe(Schema.check(Schema.isMinLength(1)), Schema.check(Schema.isMaxLength(200))),
  ),
  kind: Schema.optional(AddressBookKind),
  url: Schema.optional(
    Schema.String.pipe(
      Schema.check(Schema.isPattern(/^https:\/\/[^\s/@]+(\/\S*)?$/)),
      Schema.check(Schema.isMaxLength(2048)),
    ),
  ),
  credentials: BasicCredentials.pipe(Schema.NullOr, Schema.optional),
});
const AddressBookCreateInput = Schema.Struct({
  ...AddressBookInput.fields,
  name: Schema.required(AddressBookInput.fields.name),
  kind: Schema.required(AddressBookInput.fields.kind),
  url: Schema.required(AddressBookInput.fields.url),
});
export type AddressBookInput = typeof AddressBookInput.Type;

export const ContactsBackendSetting = Schema.Union([
  Schema.Struct({ backend: Schema.Literal("builtin") }),
  Schema.Struct({ backend: Schema.Literal("byo"), addressBookId: AddressBookId }),
]);
export type ContactsBackendSetting = typeof ContactsBackendSetting.Type;

export const BrowseCard = Schema.Struct({
  bookId: AddressBookId,
  uid: Schema.String,
  uidSynthetic: Schema.Boolean,
  href: Schema.String,
  etag: OptionalText,
  fn: Schema.String,
  org: OptionalText,
  emails: Schema.Array(Schema.String),
  ico: OptionalText,
  contactId: Schema.NullOr(ContactId),
});
export type BrowseCard = typeof BrowseCard.Type;

export const AdoptInput = Schema.Struct({
  uid: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  ico: Schema.optional(OptionalText),
  dic: Schema.optional(OptionalText),
  legalForm: Schema.optional(OptionalText),
  roles: Schema.Literals(["customer", "supplier"]).pipe(Schema.NonEmptyArray, Schema.optional),
});
export type AdoptInput = typeof AdoptInput.Type;

export const RefreshResult = Schema.Struct({
  outcome: Schema.Literals(["updated", "not_modified", "missing"]),
  contact: ContactView,
});

const BookParams = { ...WorkspaceParams, bookId: AddressBookId };

export class AddressBooksGroup extends HttpApiGroup.make("addressBooks")
  .add(
    HttpApiEndpoint.get("list", "/address-books", {
      params: WorkspaceParams,
      success: Schema.Array(AddressBookView),
      error: [UnavailableHttpError],
    }).annotate(OpenApi.Summary, "List address books"),
  )
  .add(
    HttpApiEndpoint.get("get", "/address-books/:bookId", {
      params: BookParams,
      success: AddressBookView,
      error: [UnavailableHttpError, NotFoundHttpError],
    })
      .annotate(OpenApi.Summary, "Get an address book")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.post("create", "/address-books", {
      params: WorkspaceParams,
      headers: IdempotencyHeaders,
      payload: AddressBookCreateInput,
      success: Created(AddressBookView),
      error: [InvalidHttpError, ConflictHttpError, UnavailableHttpError],
    })
      .annotate(OpenApi.Summary, "Connect an address book")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.put("update", "/address-books/:bookId", {
      params: BookParams,
      headers: IfMatchHeaders,
      payload: AddressBookInput,
      success: AddressBookView,
      error: [
        InvalidHttpError,
        ConflictHttpError,
        UnavailableHttpError,
        ...RevisionedEdgeErrors,
        NotFoundHttpError,
      ],
    })
      .annotate(OpenApi.Summary, "Update an address book")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/address-books/:bookId", {
      params: BookParams,
      headers: IfMatchHeaders,
      success: NoContent,
      error: [
        InvalidHttpError,
        ConflictHttpError,
        UnavailableHttpError,
        ...RevisionedEdgeErrors,
        NotFoundHttpError,
      ],
    }).annotate(OpenApi.Summary, "Remove an address book"),
  )
  .add(
    HttpApiEndpoint.get("getBackend", "/contacts-backend", {
      params: WorkspaceParams,
      success: ContactsBackendSetting,
      error: [UnavailableHttpError],
    }).annotate(OpenApi.Summary, "Get the contacts backend"),
  )
  // Owner only (`contact.setBackend`); the switch is one transaction with no data move.
  .add(
    HttpApiEndpoint.put("setBackend", "/contacts-backend", {
      params: WorkspaceParams,
      payload: ContactsBackendSetting,
      success: ContactsBackendSetting,
      error: [InvalidHttpError, UnavailableHttpError, NotFoundHttpError],
    }).annotate(OpenApi.Summary, "Switch the contacts backend"),
  )
  .add(
    HttpApiEndpoint.get("browse", "/address-books/:bookId/cards", {
      params: BookParams,
      query: { text: Schema.optional(Schema.String), ...PageQueryFields },
      success: Page(BrowseCard),
      error: [InvalidHttpError, UnavailableHttpError, NotFoundHttpError],
    }).annotate(OpenApi.Summary, "Browse an address book's cards"),
  )
  .add(
    HttpApiEndpoint.post("adopt", "/address-books/:bookId/cards/adopt", {
      params: BookParams,
      headers: IdempotencyHeaders,
      payload: AdoptInput,
      success: ContactView,
      error: [InvalidHttpError, ConflictHttpError, UnavailableHttpError, NotFoundHttpError],
    })
      .annotate(OpenApi.Summary, "Adopt a card as a contact")
      .annotate(Revisioned, true),
  )
  .add(
    HttpApiEndpoint.post("refresh", "/contacts/:contactId/refresh", {
      params: { ...WorkspaceParams, contactId: ContactId },
      success: RefreshResult,
      error: [InvalidHttpError, UnavailableHttpError, NotFoundHttpError],
    }).annotate(OpenApi.Summary, "Re-read an adopted contact from its address book"),
  )
  .prefix("/workspaces/:workspaceId")
  .middleware(WorkspaceMember)
  .middleware(EdgeGuard)
  .middleware(Authentication) {}
