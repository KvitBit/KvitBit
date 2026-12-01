/**
 * Adapter-local mirror of the core `RemoteAddressBook` port shapes
 * (packages/core/src/modules/addressBooks/ports.ts). `@kvitbit/adapters` does not depend on
 * `@kvitbit/core`; the server wiring maps these errors onto the core's error classes.
 */
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

export type BookKind = "carddav" | "vcf_url";

export interface BookConnection {
  readonly kind: BookKind;
  readonly url: string;
  readonly basic: { readonly username: string; readonly password: Redacted.Redacted } | null;
  readonly timeout: "interactive" | "workflow";
}

export interface RemoteCardData {
  readonly uid: string;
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
  readonly ico: string | null;
  readonly dic: string | null;
}

export type CardFetchResult =
  | { readonly _tag: "Fresh"; readonly card: RemoteCardData }
  | { readonly _tag: "NotModified" }
  | { readonly _tag: "Missing" };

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

export class CarddavUnavailable extends Schema.TaggedError<
  CarddavUnavailable,
  { readonly brand: unique symbol }
>()("CarddavUnavailable", { reason: UnavailableReason, detail: Schema.String }) {}

/** The egress guard refused the URL or a redirect hop. */
export class CarddavRefused extends Schema.TaggedError<
  CarddavRefused,
  { readonly brand: unique symbol }
>()("CarddavRefused", { detail: Schema.String }) {}

export type CarddavError = CarddavUnavailable | CarddavRefused;
