import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import { API_KEY_PREFIX } from "../../api-key";
import {
  CARDDAV_ALLOW,
  CARDDAV_BODY_MAX_BYTES,
  CARDDAV_COLLECTION_ALLOW,
  CARDDAV_DAV_HEADER,
  CARDDAV_FAILURES,
  CARDDAV_METHODS,
  CARDDAV_PRINCIPAL_PATH,
  CARDDAV_REPORTS,
  CARDDAV_REQUIRED_SCOPE,
  CARDDAV_ROOT,
  CARDDAV_UNAVAILABLE_RETRY_SECONDS,
  CARDDAV_VCARD_VERSION,
  CARDDAV_WELL_KNOWN_PATH,
  CARDDAV_WELL_KNOWN_STATUS,
  CARDDAV_WWW_AUTHENTICATE,
  type CarddavFailure,
  type CarddavMethod,
  carddavBookPath,
  carddavCardPath,
} from "../../carddav";
import { RATE_LIMITS, rateLimitText } from "../../rateLimits";
import { c, code, type DocPage, list, note, p, section, table } from "../model";

const WORKSPACE = "<workspace id>";
const CONTACT = "<contact id>";
const SERVER_URL = `$KVITBIT_BASE_URL${CARDDAV_ROOT}`;
const reports = Arr.join(Arr.map(CARDDAV_REPORTS, c), ", ");

const { forbidden, methodNotAllowed, notFound } = CARDDAV_FAILURES;
const scope = c(CARDDAV_REQUIRED_SCOPE);

// Exhaustive over CARDDAV_METHODS, so a new method needs a row here.
const METHOD_BEHAVIOR = {
  OPTIONS: `Answers without authentication. ${c(`DAV: ${CARDDAV_DAV_HEADER}`)} and ${c(`Allow: ${CARDDAV_ALLOW}`)}.`,
  GET: `Returns one card as vCard ${CARDDAV_VCARD_VERSION} with a strong ${c("ETag")}. ${c("If-None-Match")} with the current ETag answers 304. The root, the principal, and address books answer ${methodNotAllowed} with ${c(`Allow: ${CARDDAV_COLLECTION_ALLOW}`)}.`,
  HEAD: "Same as GET without the body.",
  PROPFIND: `Describes the root, the principal, an address book, or a card. ${c("Depth: 0")} describes only the target. ${c("Depth: 1")}, ${c("Depth: infinity")} or no header also lists one level of children.`,
  REPORT: `Only ${reports} on an address book. Any other REPORT type on an address book answers ${forbidden}; a REPORT on any other path answers ${notFound}.`,
} satisfies Record<CarddavMethod, string>;

// Exhaustive over CARDDAV_FAILURES, so a new refusal needs a row here.
const FAILURE_WHEN = {
  badRequest: `The body declares a ${c("DOCTYPE")} or cannot be read.`,
  unauthorized: `No Basic credential, or its password is not a valid API key. The challenge is ${c(`WWW-Authenticate: ${CARDDAV_WWW_AUTHENTICATE}`)}.`,
  forbidden: `The key lacks ${scope} and the request reads its address book or a card, or a REPORT on an address book is not a supported type.`,
  notFound:
    "The path names no resource, a REPORT targets anything but an address book, the address book or card belongs to another workspace or to one the key's user has left, or the contact is deleted or archived.",
  methodNotAllowed: `The method is not supported, or GET or HEAD targets anything but a card. ${c("Allow")} lists the methods.`,
  payloadTooLarge: "The body is larger than the body limit.",
  rateLimited: `The API key is over its rate limit. ${c("Retry-After")} gives the seconds to wait.`,
  unavailable: `Kvitbit is briefly unavailable. ${c("Retry-After")} is ${CARDDAV_UNAVAILABLE_RETRY_SECONDS} seconds.`,
} satisfies Record<CarddavFailure, string>;

const failures = Arr.map(Rec.toEntries(CARDDAV_FAILURES), ([failure, status]) => [
  String(status),
  FAILURE_WHEN[failure],
]);

export const carddavDoc: DocPage = {
  id: "carddav",
  path: "/docs/carddav",
  mirror: "/docs/carddav.md",
  navTitle: "CardDAV",
  title: "CardDAV contact sync",
  description:
    "Sync workspace contacts read-only into Apple Contacts, Thunderbird, DAVx5, or any CardDAV address book app with an API key.",
  blocks: [
    p(
      "Kvitbit serves each workspace's contacts as a read-only CardDAV (RFC 6352) address book. Connect an address book app once and it keeps your invoicing contacts in sync. Edit contacts in Kvitbit: the server refuses changes made in the app.",
    ),
    section("Server address", [
      p(
        `Point the app at ${c(SERVER_URL)}. Apps that discover the server from the host alone use ${c(CARDDAV_WELL_KNOWN_PATH)}, which redirects (${CARDDAV_WELL_KNOWN_STATUS}) to ${c(CARDDAV_ROOT)}.`,
      ),
      table(
        ["Resource", "Path"],
        [
          ["Server root and address book home set", c(CARDDAV_ROOT)],
          ["Principal", c(CARDDAV_PRINCIPAL_PATH)],
          ["Address book of one workspace", c(carddavBookPath(WORKSPACE))],
          ["One contact", c(carddavCardPath(WORKSPACE, CONTACT))],
        ],
      ),
      p(
        "Each API key belongs to one workspace, so an app connected with it sees one address book: that workspace's active contacts. Archived contacts are left out.",
      ),
    ]),
    section("Authentication", [
      p(
        `Use HTTP Basic authentication. The user name can be anything; the password is a workspace API key (${c(`${API_KEY_PREFIX}<key id>_<secret>`)}) with the ${scope} scope. The ${c("read")} access preset includes it. See [API keys](/docs/auth#api-keys) and [scopes](/docs/auth#scopes).`,
      ),
      list([
        "Sign-in sessions and OAuth access tokens are refused, and so is a key sent as a bearer token.",
        `A key without ${scope} still signs in, but reading its address book or a card answers ${forbidden}.`,
        `Cards of another workspace, and PROPFIND or REPORT on its address book, answer ${notFound}.`,
        "Revoking the key disconnects every app that uses it.",
      ]),
      note(
        "Create a separate read-only key for each device so you can revoke one without the others.",
      ),
    ]),
    section("Set up an address book app", [
      p(
        `Each app below needs your Kvitbit address, any user name, and the API key as the password. ${c("$KVITBIT_BASE_URL")} stands for your Kvitbit origin, for example ${c("https://kvitbit.com")}.`,
      ),
      list([
        `**Apple Contacts** (macOS, iOS, iPadOS): add a CardDAV account; it is listed among the other account types. Choose manual setup if asked, enter the host of ${c("$KVITBIT_BASE_URL")} as the server, any user name, and the key as the password. Contacts finds ${c(CARDDAV_ROOT)} through ${c(CARDDAV_WELL_KNOWN_PATH)}.`,
        `**Thunderbird**: add a CardDAV address book, enter any user name and ${c(SERVER_URL)} as the location, then the key when Thunderbird asks for the password. Pick the workspace address book it finds.`,
        `**DAVx5** (Android): add an account and choose to log in with a URL and user name: base URL ${c(SERVER_URL)}, any user name, and the key as the password. Enable the address book it finds.`,
        `**Other apps**: use ${c(SERVER_URL)} as the server or account URL. If the app asks for the address book URL itself, use ${c(`$KVITBIT_BASE_URL${carddavBookPath(WORKSPACE)}`)}.`,
      ]),
      p("To check the key and URL from a shell:"),
      code("sh", `curl -u "kvitbit:$KVITBIT_API_KEY" -X PROPFIND -H "Depth: 1" "${SERVER_URL}"`),
    ]),
    section("Supported methods", [
      table(
        ["Method", "Behavior"],
        Arr.map(CARDDAV_METHODS, (method) => [c(method), METHOD_BEHAVIOR[method]]),
      ),
      p(
        `Any other method, including PUT, DELETE, MKCOL, and PROPPATCH, answers ${methodNotAllowed} with ${c(`Allow: ${CARDDAV_ALLOW}`)}.`,
      ),
    ]),
    section("Sync behavior", [
      list([
        "A card's ETag is the contact's revision and changes whenever the contact changes.",
        `The address book's ${c("getctag")} changes whenever a contact is created, edited, or archived, so apps can skip an unchanged book.`,
        `Cards are vCard ${CARDDAV_VCARD_VERSION} (RFC 2426).`,
        `A multiget answers each ${c("href")} on its own: hrefs that name no card of the address book get a 404 entry in the 207 response.`,
      ]),
    ]),
    section("Limits and status codes", [
      list([
        `Request body: at most ${CARDDAV_BODY_MAX_BYTES / 1024} KiB.`,
        `Rate limit: ${rateLimitText(RATE_LIMITS.dav)} per ${RATE_LIMITS.dav.per}, answered with ${RATE_LIMITS.dav.status} rather than 429 because CardDAV apps retry a 503.`,
      ]),
      table(["Status", "When"], failures),
    ]),
  ],
};
