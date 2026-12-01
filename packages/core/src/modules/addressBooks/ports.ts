/**
 * Ports of the BYO address book (Track B, carddav-design §3-§5, §8). Adapters live in
 * `@kvitbit/adapters` (carddav client, secret box); the core owns the state machine and
 * the anchors. Remote I/O never runs inside a `CoreStore.transaction` (design §4).
 */

import type { WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export const AddressBookKind = Schema.Literals(["carddav", "vcf_url"]);
export type AddressBookKind = typeof AddressBookKind.Type;

export const AddressBookHealth = Schema.Literals(["healthy", "unstable", "damaged"]);
export type AddressBookHealth = typeof AddressBookHealth.Type;

export const ContactsBackend = Schema.Literals(["builtin", "byo"]);
export type ContactsBackend = typeof ContactsBackend.Type;

/** Where and how to reach one remote book. Credentials stay `Redacted` while in scope. */
export interface RemoteBookConnection {
  readonly kind: AddressBookKind;
  /** https URL of the CardDAV collection or the `.vcf` file. */
  readonly url: string;
  readonly basic: { readonly username: string; readonly password: Redacted.Redacted } | null;
  /** 5 s interactive, 30 s in workflows (design §4). */
  readonly timeout: "interactive" | "workflow";
}

/** The particulars one remote card carries, decoded by the vCard codec. */
export interface RemoteCard {
  readonly uid: string;
  /** True when the card had no UID and `uid` is `sha256(FN|first EMAIL|ORG)`. */
  readonly uidSynthetic: boolean;
  readonly href: string;
  readonly etag: string | null;
  readonly fn: string;
  readonly org: string | null;
  readonly emails: readonly string[];
  readonly phone: string | null;
  readonly note: string | null;
  readonly address: {
    readonly street: string | null;
    readonly city: string | null;
    readonly postalCode: string | null;
    readonly country: string | null;
  } | null;
  /** `X-KVITBIT-ICO` / `X-KVITBIT-DIC` when present. */
  readonly ico: string | null;
  readonly dic: string | null;
}

/** A transient failure: timeout, DNS, TLS, connection, 5xx, 401/403 (design §5). */
export class RemoteUnavailable extends Schema.TaggedError<
  RemoteUnavailable,
  { readonly brand: unique symbol }
>()("RemoteUnavailable", {
  reason: Schema.Literals([
    "timeout",
    "network",
    "tls",
    "server",
    "credentials",
    "too_large",
    "malformed",
  ]),
  detail: Schema.String,
}) {}

/** The URL failed the egress guard (scheme, port, denied address, APP_ORIGIN, *.run.app). */
export class RemoteRefused extends Schema.TaggedError<
  RemoteRefused,
  { readonly brand: unique symbol }
>()("RemoteRefused", {
  detail: Schema.String,
}) {}

/** Result of a conditional fetch of one card or a `.vcf` file. */
export type CardFetch =
  | { readonly _tag: "Fresh"; readonly card: RemoteCard }
  | { readonly _tag: "NotModified" }
  /** Confirmed 404/410: not a server failure (design §2, §5). */
  | { readonly _tag: "Missing" };

/** Read-only client for one remote book. Implemented in `@kvitbit/adapters/carddav`. */
export class RemoteAddressBook extends Context.Service<
  RemoteAddressBook,
  {
    /** Cheap reachability check (PROPFIND Depth 0 or HEAD) driving the health state machine. */
    readonly probe: (
      book: RemoteBookConnection,
    ) => Effect.Effect<void, RemoteUnavailable | RemoteRefused>;
    /** Every card of the book, served from the byte-capped per-instance ETag index. */
    readonly list: (
      workspaceId: WorkspaceId,
      bookId: string,
      book: RemoteBookConnection,
    ) => Effect.Effect<readonly RemoteCard[], RemoteUnavailable | RemoteRefused>;
    /** Conditional GET of one card (`If-None-Match: etag`); for `vcf_url`, `href` is the file URL and the card is picked by `uid`. */
    readonly fetchCard: (
      book: RemoteBookConnection,
      ref: { readonly href: string; readonly uid: string; readonly etag: string | null },
    ) => Effect.Effect<CardFetch, RemoteUnavailable | RemoteRefused>;
  }
>()("@kvitbit/core/modules/addressBooks/ports/RemoteAddressBook") {}

/** AES-256-GCM envelope `{v, kid, iv, ct}` with AAD `workspaceId|bookId` (design §8). */
export class SecretBox extends Context.Service<
  SecretBox,
  {
    readonly seal: (
      aad: { readonly workspaceId: string; readonly bookId: string },
      plaintext: Redacted.Redacted,
    ) => Effect.Effect<string, SecretBoxError>;
    readonly open: (
      aad: { readonly workspaceId: string; readonly bookId: string },
      envelope: string,
    ) => Effect.Effect<Redacted.Redacted, SecretBoxError>;
  }
>()("@kvitbit/core/modules/addressBooks/ports/SecretBox") {}

export class SecretBoxError extends Schema.TaggedError<
  SecretBoxError,
  { readonly brand: unique symbol }
>()("SecretBoxError", {
  reason: Schema.Literals(["unknown_kid", "malformed", "auth_failed", "no_key"]),
}) {}

/** ADR-0009-compatible alert params (design §5.1). Replace with `Alerts.emit` when ADR-0009 lands. */
export type CarddavAlertParams =
  | {
      readonly topic: "carddav.server_unstable";
      readonly version: 1;
      readonly serverId: string;
      readonly serverName: string;
      readonly consecutiveFailures: number;
      readonly reason: string;
    }
  | {
      readonly topic: "carddav.server_damaged";
      readonly version: 1;
      readonly serverId: string;
      readonly serverName: string;
      readonly pausedScheduleCount: number;
      readonly reason: string;
    };

export interface AlertInput {
  readonly workspaceId: WorkspaceId;
  readonly params: CarddavAlertParams;
  readonly actorUserId: null;
  readonly resource: { readonly type: "carddav_server"; readonly id: string };
  /** Carries `outageId` so a later outage is never suppressed. */
  readonly dedupeKey: string;
}

/** Emitted inside the transaction that writes the health transition (design §5.1). */
export class AlertSink extends Context.Service<
  AlertSink,
  { readonly emit: (input: AlertInput) => Effect.Effect<void> }
>()("@kvitbit/core/modules/addressBooks/ports/AlertSink") {}
