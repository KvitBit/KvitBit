/**
 * Read-only CardDAV (RFC 6352) at /dav. `apps/server/src/http/dav` serves these values and
 * `/docs/carddav` tabulates them; parity tests in both packages hold each side to this module.
 */

import type { Scope } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import { RATE_LIMITS } from "./rateLimits";

/** The mount path; the router serves `/dav` and everything under `/dav/`. */
export const CARDDAV_MOUNT = "/dav";
/** Server root and address book home set. */
export const CARDDAV_ROOT = `${CARDDAV_MOUNT}/`;
/** RFC 6764 discovery path, redirected to {@link CARDDAV_ROOT}. */
export const CARDDAV_WELL_KNOWN_PATH = "/.well-known/carddav";
export const CARDDAV_WELL_KNOWN_STATUS = 301;
export const CARDDAV_PRINCIPAL_PATH = `${CARDDAV_ROOT}principal/`;
export const CARDDAV_CARD_EXTENSION = ".vcf";

/** One address book per Workspace. */
export const carddavBookPath = (workspaceId: string): string => `${CARDDAV_ROOT}${workspaceId}/`;
/** One card per Contact, inside its Workspace's address book. */
export const carddavCardPath: {
  (contactId: string): (workspaceId: string) => string;
  (workspaceId: string, contactId: string): string;
} = Fn.dual(
  2,
  (workspaceId: string, contactId: string): string =>
    `${carddavBookPath(workspaceId)}${contactId}${CARDDAV_CARD_EXTENSION}`,
);

/** Every method the server answers; anything else is 405 with these in `Allow`. */
export const CARDDAV_METHODS = ["OPTIONS", "GET", "HEAD", "PROPFIND", "REPORT"] as const;
export type CarddavMethod = (typeof CARDDAV_METHODS)[number];
export const CARDDAV_ALLOW = Arr.join(CARDDAV_METHODS, ", ");
/** `Allow` of a GET or HEAD on a target that is not a card (root, principal, address book). */
export const CARDDAV_COLLECTION_ALLOW = Arr.join(
  Arr.filter(CARDDAV_METHODS, (method) => method !== "GET" && method !== "HEAD"),
  ", ",
);
/** The OPTIONS `DAV` header: class 1, class 3 and CardDAV. */
export const CARDDAV_DAV_HEADER = "1, 3, addressbook";
/** REPORT types an address book answers; every other REPORT is refused. */
export const CARDDAV_REPORTS = ["addressbook-multiget"] as const;

const REALM = "Kvitbit CardDAV";
export const CARDDAV_WWW_AUTHENTICATE = `Basic realm="${REALM}", charset="UTF-8"`;
/** The Basic password is a Workspace API Key holding this scope; the user name is ignored. */
export const CARDDAV_REQUIRED_SCOPE = "contacts:read" satisfies Scope;

/** Largest PROPFIND or REPORT body read. */
export const CARDDAV_BODY_MAX_BYTES = 64 * 1024;
export const CARDDAV_VCARD_VERSION = "3.0";
/** `Retry-After` when a dependency is briefly unavailable. */
export const CARDDAV_UNAVAILABLE_RETRY_SECONDS = 30;

/** Status of each documented refusal, in status order. The rate limit is `RATE_LIMITS.dav`. */
export const CARDDAV_FAILURES = {
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  methodNotAllowed: 405,
  payloadTooLarge: 413,
  rateLimited: RATE_LIMITS.dav.status,
  unavailable: 503,
} as const;
export type CarddavFailure = keyof typeof CARDDAV_FAILURES;
