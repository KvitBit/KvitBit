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
/** `Allow` of a GET or HEAD on a collection, which has no body to fetch. */
export const CARDDAV_COLLECTION_ALLOW = Arr.join(
  Arr.filter(CARDDAV_METHODS, (method) => method !== "GET" && method !== "HEAD"),
  ", ",
);
/** The OPTIONS `DAV` header: class 1, class 3 and CardDAV. */
export const CARDDAV_DAV_HEADER = "1, 3, addressbook";
/** REPORT types an address book answers; every other REPORT is refused. */
export const CARDDAV_REPORTS = ["addressbook-multiget"] as const;

export const CARDDAV_REALM = "Kvitbit CardDAV";
export const CARDDAV_WWW_AUTHENTICATE = `Basic realm="${CARDDAV_REALM}", charset="UTF-8"`;
/** The Basic password is a Workspace API Key holding this scope; the user name is ignored. */
export const CARDDAV_REQUIRED_SCOPE = "contacts:read" satisfies Scope;

/** Largest PROPFIND or REPORT body read. */
export const CARDDAV_BODY_MAX_BYTES = 64 * 1024;
export const CARDDAV_VCARD_VERSION = "3.0";
export const CARDDAV_RATE_LIMIT = RATE_LIMITS.dav;
/** `Retry-After` when a dependency is briefly unavailable. */
export const CARDDAV_UNAVAILABLE_RETRY_SECONDS = 30;

/** Documented refusals, in status order. `when` is integrator-facing prose (Markdown subset). */
export const CARDDAV_FAILURES = {
  badRequest: { status: 400, when: "The body declares a `DOCTYPE` or cannot be read." },
  unauthorized: {
    status: 401,
    when: `No Basic credential, or its password is not a valid API key. The challenge is \`WWW-Authenticate: ${CARDDAV_WWW_AUTHENTICATE}\`.`,
  },
  forbidden: {
    status: 403,
    when: `The key lacks \`${CARDDAV_REQUIRED_SCOPE}\`, or a REPORT on an address book is not one of the supported types.`,
  },
  notFound: {
    status: 404,
    when: "The path names no resource, another workspace's address book, or a deleted or archived contact.",
  },
  methodNotAllowed: {
    status: 405,
    when: "The method is not supported, or GET or HEAD targets a collection. `Allow` lists the methods.",
  },
  payloadTooLarge: { status: 413, when: "The body is larger than the body limit." },
  rateLimited: {
    status: CARDDAV_RATE_LIMIT.status,
    when: "The API key is over its rate limit. `Retry-After` gives the seconds to wait.",
  },
  unavailable: {
    status: 503,
    when: `Kvitbit is briefly unavailable. \`Retry-After\` is ${CARDDAV_UNAVAILABLE_RETRY_SECONDS} seconds.`,
  },
} as const;
