/**
 * Driven ports (core-ports section 6) and the request-scoped RequestOutcome (section 2.1).
 * Interfaces only. Port errors are internal `Schema.TaggedError`s; modules translate them to
 * `Unavailable`, so provider details never cross the seam.
 *
 * The spec names the port errors and gives the value types only as field lists in comments;
 * field types below follow those comments.
 */
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import type { CnbFixing } from "./engines/fx";
import type { Conflict, Invalid, NotFound, Unavailable } from "./errors";
import { type BankMailFeedId, type BankMailToken, RequestKey, type WorkspaceId } from "./ids";
import type { AddressBookKind, IsoDate } from "./vocabulary";

export type { CnbFixing } from "./engines/fx";
export { AddressBookHealth, AddressBookKind, ContactsBackend } from "./vocabulary";

// CompanyRegistry ---------------------------------------------------------------------------

/** ARES record. Carries no VAT-payer flag: ARES dic presence does not prove payer status. */
export interface RegistryRecord {
  readonly name: string;
  readonly address: {
    readonly street: string;
    readonly city: string;
    readonly postalCode: string;
    readonly country: string;
  };
  readonly dic: string | null;
  readonly legalForm: string;
  readonly registerEntry: string | null;
  /**
   * True when the registry confirms a natural person in the Trade Register (RŽP) without a
   * commercial-register file mark; core uses this to prefill the localized §435 line.
   */
  readonly tradeRegister?: boolean;
  /** Dissolution date; feeds RegistryResult.terminatedOn (core-ports 4.1). */
  readonly terminatedOn: IsoDate | null;
}

export class RegistryUnavailable extends Schema.TaggedError<
  RegistryUnavailable,
  { readonly brand: unique symbol }
>()("RegistryUnavailable", {
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Czech business register. Core validates the IČO checksum and caches results. */
export class CompanyRegistry extends Context.Service<
  CompanyRegistry,
  {
    readonly lookup: (ico: string) => Effect.Effect<RegistryRecord | null, RegistryUnavailable>;
  }
>()("@kvitbit/domain/ports/CompanyRegistry") {}

// ExchangeRates -----------------------------------------------------------------------------

export class RatesUnavailable extends Schema.TaggedError<
  RatesUnavailable,
  { readonly brand: unique symbol }
>()("RatesUnavailable", {
  cause: Schema.optional(Schema.Defect()),
}) {}

/** CNB daily fixing. Returns the latest fixing published on or before `date`. */
export class ExchangeRates extends Context.Service<
  ExchangeRates,
  {
    readonly fixing: (date: IsoDate) => Effect.Effect<CnbFixing, RatesUnavailable>;
  }
>()("@kvitbit/domain/ports/ExchangeRates") {}

// EmailSender -------------------------------------------------------------------------------

export interface OutboundEmail {
  readonly to: ReadonlyArray<string>;
  readonly cc?: ReadonlyArray<string>;
  readonly replyTo: string | null;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly attachments: ReadonlyArray<{
    readonly filename: string;
    readonly contentType: string;
    readonly bytes: Uint8Array;
  }>;
  readonly tags: Readonly<Record<string, string>>;
}

/** Permanent (bad address, policy); never retried. */
export class EmailRejected extends Schema.TaggedError<
  EmailRejected,
  { readonly brand: unique symbol }
>()("EmailRejected", {
  cause: Schema.optional(Schema.Defect()),
}) {}
/** The provider certainly did not take the message; retrying or failing over is safe. */
export class EmailNotAccepted extends Schema.TaggedError<
  EmailNotAccepted,
  { readonly brand: unique symbol }
>()("EmailNotAccepted", {
  cause: Schema.optional(Schema.Defect()),
}) {}
/** Timeout or dropped connection after sending; retry the SAME provider with the same key only. */
export class EmailOutcomeUnknown extends Schema.TaggedError<
  EmailOutcomeUnknown,
  { readonly brand: unique symbol }
>()("EmailOutcomeUnknown", {
  provider: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Transactional email. The idempotency key is the delivery id. */
export class EmailSender extends Context.Service<
  EmailSender,
  {
    readonly send: (
      message: OutboundEmail,
      opts: {
        readonly idempotencyKey: string;
        /** Durable provider pin persisted on the outbox row after an uncertain attempt. */
        readonly pinnedProvider?: string | null | undefined;
      },
    ) => Effect.Effect<
      { readonly provider: string; readonly providerMessageId: string },
      EmailRejected | EmailNotAccepted | EmailOutcomeUnknown
    >;
  }
>()("@kvitbit/domain/ports/EmailSender") {}

// PushSender --------------------------------------------------------------------------------

/**
 * A PII-free push (ADR-0010): generic localized title/body plus opaque ids only. Never put
 * amounts, contact names or document numbers here.
 */
export interface OutboundPush {
  /** Decrypted provider token (FCM/APNs) or the Web Push subscription JSON. */
  readonly token: string;
  readonly platform: "android_fcm" | "ios_apns" | "web_push";
  readonly title: string;
  readonly body: string;
  readonly data: {
    readonly notificationId: string;
    readonly resourceType: string | null;
    readonly resourceId: string | null;
  };
}

/** The token is permanently dead (FCM UNREGISTERED, Web Push 404/410): revoke the device. */
export class PushTokenInvalid extends Schema.TaggedError<
  PushTokenInvalid,
  { readonly brand: unique symbol }
>()("PushTokenInvalid", {
  cause: Schema.optional(Schema.Defect()),
}) {}
/** Transient provider failure; retrying the same push is safe. */
export class PushNotAccepted extends Schema.TaggedError<
  PushNotAccepted,
  { readonly brand: unique symbol }
>()("PushNotAccepted", {
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Push transport. `enabled: false` (mode `disabled`) means no push deliveries are queued. */
export class PushSender extends Context.Service<
  PushSender,
  {
    readonly enabled: boolean;
    /** Which concrete push transports are configured on this server. */
    readonly transports: {
      readonly fcm: boolean;
      readonly webPush: boolean;
    };
    /** Web Push VAPID public key, when the web_push transport is configured. */
    readonly vapidPublicKey: string | null;
    readonly send: (
      message: OutboundPush,
      opts: { readonly idempotencyKey: string },
    ) => Effect.Effect<
      { readonly provider: string; readonly providerMessageId: string },
      PushTokenInvalid | PushNotAccepted
    >;
  }
>()("@kvitbit/domain/ports/PushSender") {}

/**
 * Encrypts push tokens at rest (ADR-0010: AES-256-GCM under KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY)
 * and derives the SHA-256 `token_hash` used for dedupe. A decrypt failure is a defect.
 */
export class PushTokenCipher extends Context.Service<
  PushTokenCipher,
  {
    readonly encrypt: (token: string) => Effect.Effect<string>;
    readonly decrypt: (ciphertext: string) => Effect.Effect<string>;
    readonly hash: (token: string) => Effect.Effect<string>;
  }
>()("@kvitbit/domain/ports/PushTokenCipher") {}

// WebhookSender -----------------------------------------------------------------------------

/** A signed outbound webhook POST (ADR-0011, ADR-0016). `body` is the exact JSON that gets signed. */
export interface OutboundWebhook {
  readonly url: string;
  /** Decrypted signing secret; HMAC-SHA256 over `${timestamp}.${body}` → X-Kvitbit-Signature. */
  readonly secret: string;
  /** Previous signing secret when a rotation grace window is active; emits a second signature. */
  readonly previousSecret?: string | undefined;
  readonly body: string;
  readonly eventId: string;
}

/** Delivery timing and HTTP status returned by `WebhookSender.send`. */
export interface WebhookSendResult {
  readonly status: number;
  readonly durationMs?: number | undefined;
}

/** The URL is refused (non-HTTPS, private/loopback/link-local address, redirect): never retry. */
export class WebhookRejected extends Schema.TaggedError<
  WebhookRejected,
  { readonly brand: unique symbol }
>()("WebhookRejected", {
  reason: Schema.String,
  status: Schema.optional(Schema.Int),
  durationMs: Schema.optional(Schema.Int),
}) {}
/** Network error or non-2xx answer; retrying the same POST is safe (receivers dedupe on event id). */
export class WebhookNotAccepted extends Schema.TaggedError<
  WebhookNotAccepted,
  { readonly brand: unique symbol }
>()("WebhookNotAccepted", {
  status: Schema.optional(Schema.Int),
  durationMs: Schema.optional(Schema.Int),
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Outbound webhook transport. `enabled: false` (mode `disabled`) queues no webhook deliveries. */
export class WebhookSender extends Context.Service<
  WebhookSender,
  {
    readonly enabled: boolean;
    readonly send: (
      message: OutboundWebhook,
    ) => Effect.Effect<WebhookSendResult, WebhookRejected | WebhookNotAccepted>;
  }
>()("@kvitbit/domain/ports/WebhookSender") {}

/** Encrypts webhook signing secrets at rest (AES-256-GCM, ADR-0011). Decrypt failure is a defect. */
export class WebhookSecretCipher extends Context.Service<
  WebhookSecretCipher,
  {
    readonly encrypt: (secret: string) => Effect.Effect<string>;
    readonly decrypt: (ciphertext: string) => Effect.Effect<string>;
  }
>()("@kvitbit/domain/ports/WebhookSecretCipher") {}

// BankMailTokens ----------------------------------------------------------------------------

/**
 * Derives and hashes dot-prefixed Bank Mail Feed routing tokens (`bank.<token>@<domain>`,
 * ADR-0015). Tokens are deterministic HKDF-SHA256 values of `(feedId, tokenEpoch)` under
 * `BETTER_AUTH_SECRET`, so Postgres stores only `token_hash` (SHA-256) and `token_epoch`.
 * `domain: null` means bank-mail ingestion is not configured on this server.
 */
export class BankMailTokens extends Context.Service<
  BankMailTokens,
  {
    readonly domain: string | null;
    readonly derive: (
      feedId: BankMailFeedId,
      tokenEpoch: number,
    ) => Effect.Effect<{
      readonly token: BankMailToken;
      readonly address: string;
      readonly tokenHash: string;
    }>;
    readonly hash: (token: BankMailToken) => Effect.Effect<string>;
  }
>()("@kvitbit/domain/ports/BankMailTokens") {}

// BlobStorage -------------------------------------------------------------------------------

/** Core-chosen, Workspace-prefixed object key. */
export const BlobKey = Schema.String.pipe(Schema.brand("BlobKey"));
export type BlobKey = typeof BlobKey.Type;

export class BlobTooLarge extends Schema.TaggedError<
  BlobTooLarge,
  { readonly brand: unique symbol }
>()("BlobTooLarge", { maxBytes: Schema.Finite }) {}
export class BlobMissing extends Schema.TaggedError<
  BlobMissing,
  { readonly brand: unique symbol }
>()("BlobMissing", {
  key: BlobKey,
}) {}
export class BlobUnavailable extends Schema.TaggedError<
  BlobUnavailable,
  { readonly brand: unique symbol }
>()("BlobUnavailable", {
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Attachments and rendered PDFs. */
export class BlobStorage extends Context.Service<
  BlobStorage,
  {
    readonly put: <E = never>(
      key: BlobKey,
      body: Stream.Stream<Uint8Array, E>,
      meta: { readonly contentType: string; readonly maxBytes: number },
    ) => Effect.Effect<
      { readonly key: BlobKey; readonly bytes: number; readonly sha256: string },
      BlobTooLarge | BlobUnavailable | E
    >;
    readonly get: (
      key: BlobKey,
    ) => Effect.Effect<Stream.Stream<Uint8Array, BlobUnavailable>, BlobMissing | BlobUnavailable>;
    readonly delete: (key: BlobKey) => Effect.Effect<void, BlobUnavailable>; // idempotent
  }
>()("@kvitbit/domain/ports/BlobStorage") {}

// RemoteAddressBook & SecretBox (BYO CardDAV / vCard) ---------------------------------------

export type BookKind = AddressBookKind;

/** Where and how to reach one remote book. Credentials stay `Redacted` while in scope. */
export interface BookConnection {
  readonly kind: BookKind;
  /** https URL of the CardDAV collection or the `.vcf` file. */
  readonly url: string;
  readonly basic: { readonly username: string; readonly password: Redacted.Redacted } | null;
  /** 5 s interactive, 30 s in workflows (carddav-design §4). */
  readonly timeout: "interactive" | "workflow";
}
export type RemoteBookConnection = BookConnection;

/** The particulars one remote card carries, decoded by the vCard codec. */
export interface RemoteCardData {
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
export type RemoteCard = RemoteCardData;

/** Result of a conditional fetch of one card or a `.vcf` file. */
export type CardFetchResult =
  | { readonly _tag: "Fresh"; readonly card: RemoteCardData }
  | { readonly _tag: "NotModified" }
  /** Confirmed 404/410: not a server failure (carddav-design §2, §5). */
  | { readonly _tag: "Missing" };
export type CardFetch = CardFetchResult;

export const UnavailableReason = Schema.Literals([
  "timeout",
  "network",
  "tls",
  "server",
  "credentials",
  "too_large",
  "malformed",
]);
export type UnavailableReason = typeof UnavailableReason.Type;

/** A transient failure: timeout, DNS, TLS, connection, 5xx, 401/403 (carddav-design §5). */
export class CarddavUnavailable extends Schema.TaggedError<
  CarddavUnavailable,
  { readonly brand: unique symbol }
>()("CarddavUnavailable", {
  reason: UnavailableReason,
  detail: Schema.String,
}) {}

/** The URL failed the egress guard (scheme, port, denied address, APP_ORIGIN, *.run.app). */
export class CarddavRefused extends Schema.TaggedError<
  CarddavRefused,
  { readonly brand: unique symbol }
>()("CarddavRefused", {
  detail: Schema.String,
}) {}

export type CarddavError = CarddavUnavailable | CarddavRefused;

/** Read-only client for one remote book. Implemented in `@kvitbit/adapters/carddav`. */
export class RemoteAddressBook extends Context.Service<
  RemoteAddressBook,
  {
    /** Cheap reachability check (PROPFIND Depth 0 or HEAD) driving the health state machine. */
    readonly probe: (book: BookConnection) => Effect.Effect<void, CarddavError>;
    /** Every card of the book, served from the byte-capped per-instance ETag index. */
    readonly list: (
      workspaceId: WorkspaceId,
      bookId: string,
      book: BookConnection,
    ) => Effect.Effect<readonly RemoteCardData[], CarddavError>;
    /** Conditional GET of one card (`If-None-Match: etag`); for `vcf_url`, `href` is the file URL and the card is picked by `uid`. */
    readonly fetchCard: (
      book: BookConnection,
      ref: { readonly href: string; readonly uid: string; readonly etag: string | null },
    ) => Effect.Effect<CardFetchResult, CarddavError>;
  }
>()("@kvitbit/domain/ports/RemoteAddressBook") {}

export interface SecretBoxAad {
  readonly workspaceId: string;
  readonly bookId: string;
}

export class SecretBoxError extends Schema.TaggedError<
  SecretBoxError,
  { readonly brand: unique symbol }
>()("SecretBoxError", {
  reason: Schema.Literals(["unknown_kid", "malformed", "auth_failed", "no_key"]),
}) {}

export class SecretBoxKeyringError extends Schema.TaggedError<
  SecretBoxKeyringError,
  { readonly brand: unique symbol }
>()("SecretBoxKeyringError", {
  message: Schema.String,
}) {}

/** AES-256-GCM envelope `{v, kid, iv, ct}` with AAD `workspaceId|bookId` (carddav-design §8). */
export class SecretBox extends Context.Service<
  SecretBox,
  {
    readonly seal: (
      aad: SecretBoxAad,
      plaintext: Redacted.Redacted,
    ) => Effect.Effect<string, SecretBoxError>;
    readonly open: (
      aad: SecretBoxAad,
      envelope: string,
    ) => Effect.Effect<Redacted.Redacted, SecretBoxError>;
  }
>()("@kvitbit/domain/ports/SecretBox") {}

// RequestOptions & RequestOutcome -----------------------------------------------------------

/** Typed failures an idempotency `onClaim` hook may return inside the claim transaction. */
export type OnClaimError = Invalid | Conflict | NotFound | Unavailable;

/**
 * Retry-safety token and optional in-transaction claim hook. HTTP maps `Idempotency-Key` to
 * `requestKey`; MCP passes `onClaim` to verify confirmations atomically with the request-log
 * claim. Never part of wire DTO schemas.
 */
export const RequestOptions = Schema.Struct({ requestKey: Schema.optional(RequestKey) });
export interface RequestOptions<E extends OnClaimError = OnClaimError> {
  readonly requestKey?: RequestKey | undefined;
  readonly onClaim?: ((replayed: boolean) => Effect.Effect<void, E>) | undefined;
}

/**
 * Replay signal (core-ports 2.1). Optional: core reads it with `Effect.serviceOption`, so it
 * never appears in a method's `R` channel. The Ref-backed `make` belongs to the core package.
 */
export class RequestOutcome extends Context.Service<
  RequestOutcome,
  {
    readonly markReplayed: Effect.Effect<void>;
    readonly replayed: Effect.Effect<boolean>;
  }
>()("@kvitbit/domain/ports/RequestOutcome") {}

/** A compatibility retry may return a live matching request, never create a new one. */
export const ReplayOnly = Context.Reference<boolean>("@kvitbit/domain/ports/ReplayOnly", {
  defaultValue: () => false,
});
