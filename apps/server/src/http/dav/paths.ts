/** /dav URL space: root (home set), principal, one address book per Workspace, one card per Contact. */
import { ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export const DAV_ROOT = "/dav/";
export const PRINCIPAL_PATH = "/dav/principal/";
export const bookPath = (workspaceId: string): string => `/dav/${workspaceId}/`;
export const cardPath: {
  (contactId: string): (workspaceId: string) => string;
  (workspaceId: string, contactId: string): string;
} = Fn.dual(2, (workspaceId: string, contactId: string) => `/dav/${workspaceId}/${contactId}.vcf`);

export type DavTarget =
  | { readonly _tag: "Root" }
  | { readonly _tag: "Principal" }
  | { readonly _tag: "Book"; readonly workspaceId: WorkspaceId }
  | { readonly _tag: "Card"; readonly workspaceId: WorkspaceId; readonly contactId: ContactId }
  | { readonly _tag: "Unknown" };

const decodeWorkspaceId = Schema.decodeUnknownOption(WorkspaceId);
const decodeContactId = Schema.decodeUnknownOption(ContactId);
const unknown: DavTarget = { _tag: "Unknown" };

const cardTarget = (workspaceId: WorkspaceId, file: string): DavTarget =>
  Str.endsWith(".vcf")(file)
    ? Option.match(decodeContactId(Str.slice(0, -".vcf".length)(file)), {
        onNone: () => unknown,
        onSome: (contactId) => ({ _tag: "Card", workspaceId, contactId }),
      })
    : unknown;

const workspaceTarget = (segments: ReadonlyArray<string>): DavTarget =>
  Option.match(decodeWorkspaceId(segments[0]), {
    onNone: () => unknown,
    onSome: (workspaceId): DavTarget =>
      segments.length === 1
        ? { _tag: "Book", workspaceId }
        : cardTarget(workspaceId, segments[1] ?? ""),
  });

/**
 * The router matches paths case-insensitively but Cloud Armor's /dav throttle does not, so only
 * the exact lowercase prefix is served.
 */
export const isCanonicalDavPath = (pathname: string): boolean =>
  pathname === "/dav" || Str.startsWith("/dav/")(pathname);

/** Maps a request pathname under /dav to its resource; anything else is `Unknown` (404). */
export const parseDavPath = (pathname: string): DavTarget => {
  if (!isCanonicalDavPath(pathname)) return unknown;
  const segments = Arr.filter(Str.split(Str.slice("/dav".length)(pathname), "/"), Str.isNonEmpty);
  if (segments.length === 0) return { _tag: "Root" };
  if (segments.length === 1 && segments[0] === "principal") return { _tag: "Principal" };
  return segments.length <= 2 ? workspaceTarget(segments) : unknown;
};
