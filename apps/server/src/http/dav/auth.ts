/**
 * /dav authentication: HTTP Basic only, the password being a `kvb_` Workspace API Key (any
 * user name). Sessions and `/mcp` OAuth tokens never reach the resolver's key path, so they fail.
 */
import { isApiKeyBearer, type Principal } from "@kvitbit/api-contract";
import { can } from "@kvitbit/core";
import {
  Caller,
  type MemberCaller,
  type WorkspaceId,
  type Workspaces,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import type { PrincipalResolverShape } from "../../auth/PrincipalResolver";

export const DAV_REALM = 'Basic realm="Kvitbit CardDAV", charset="UTF-8"';

export interface DavKey {
  readonly principal: Principal;
  readonly keyId: string;
  readonly keyName: string;
  readonly workspaceId: WorkspaceId;
}

const BASIC = /^Basic\s+(\S+)\s*$/iu;

/** The API Key carried as the Basic password, if the header is a well-formed Basic credential. */
export const basicApiKey = (header: string | undefined): Option.Option<string> => {
  const match = BASIC.exec(header ?? "");
  if (match === null) return Option.none();
  const decoded = Base64.decodeString(match[1] ?? "");
  if (Result.isFailure(decoded)) return Option.none();
  const password = Option.match(Str.indexOf(":")(decoded.success), {
    onNone: () => "",
    onSome: (colon) => Str.slice(colon + 1)(decoded.success),
  });
  return isApiKeyBearer(password) ? Option.some(password) : Option.none();
};

/** Resolves the Basic credential to its API Key principal; `None` means 401. */
export const authenticateDav = Effect.fn("Dav.authenticate")(function* (
  resolver: PrincipalResolverShape,
  appOrigin: string,
  authorization: string | undefined,
) {
  const key = basicApiKey(authorization);
  if (Option.isNone(key)) return Option.none<DavKey>();
  const request = new Request(new URL("/dav/", appOrigin).toString(), {
    headers: { authorization: `Bearer ${key.value}` },
  });
  const principal = yield* resolver.fromApiRequest(request).pipe(Effect.option);
  if (Option.isNone(principal)) return Option.none<DavKey>();
  const credential = principal.value.credential;
  if (credential._tag !== "ApiKey") return Option.none<DavKey>();
  return Option.some<DavKey>({
    principal: principal.value,
    keyId: credential.keyId,
    keyName: credential.keyName,
    workspaceId: credential.workspaceId,
  });
});

/**
 * Enters the key's Workspace as a Member caller allowed `contact.read`. `None` covers a foreign
 * Workspace, a lost membership and a key without `contacts:read`; the server answers 404 for all.
 */
export const enterDavWorkspace = Effect.fn("Dav.enterWorkspace")(function* (
  workspaces: Workspaces["Service"],
  key: DavKey,
  workspaceId: WorkspaceId,
) {
  if (key.workspaceId !== workspaceId) return Option.none<MemberCaller>();
  const account = Caller.account({
    userId: key.principal.userId,
    email: key.principal.email,
    locale: key.principal.locale,
    channel: "api",
  });
  const scopes = key.principal.credential._tag === "ApiKey" ? key.principal.credential.scopes : [];
  const member = yield* workspaces
    .enter(account, workspaceId, {
      scopes,
      channel: "api",
      client: { kind: "api_key", id: key.keyId, name: key.keyName },
    })
    .pipe(Effect.option);
  return Option.filter(member, (caller) => can(caller, "contact.read"));
});
