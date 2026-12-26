import { describe, expect, test } from "bun:test";
import { Conflict, Forbidden, Invalid, NotFound, Unavailable } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpApi from "effect/http-api/HttpApi";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as Str from "effect/String";
import {
  Api,
  Authentication,
  DeprecationHeaders,
  EdgeGuard,
  FreshSession,
  InvalidBotProof,
  NotModified,
  OriginRejected,
  PayloadTooLarge,
  PreconditionFailed,
  PreconditionRequired,
  RateLimited,
  Revisioned,
  SchemaErrors,
  SessionOnly,
  ShareLinkVisitor,
  Unauthorized,
  WorkspaceMember,
} from "../src/index";
import { decodeReflectedSchema } from "./reflected-http-schema";

/**
 * The endpoint tables of http-mcp-contracts section 3.5, one row per endpoint:
 * group, endpoint, method, path, success status, flags (M = If-Match, I = Idempotency-Key,
 * E = ETag/Revisioned). `{ws}` is `/api/v1/workspaces/:workspaceId`. Binary and SSE successes are
 * streamed and carry status 200 implicitly ("bin" and "sse").
 */
const SPEC = `
config getConfig GET /api/v1/config 200 -
botProtection issueChallenge GET /api/v1/bot-protection/challenges/:scope 200,204 -
publicShare open GET /api/v1/share/:token 200 -
publicShare pdf GET /api/v1/share/:token/pdf bin -
publicShare logo GET /api/v1/share/:token/logo bin -
invitations peek GET /api/v1/invitations/:token 200 -
invitations accept POST /api/v1/invitations/:token/accept 200 -
cliAuth start POST /api/v1/cli-auth/start 200 -
cliAuth poll POST /api/v1/cli-auth/poll 200 -
cliAuth getSession GET /api/v1/cli-auth/sessions/:token 200 -
cliAuth decide POST /api/v1/cli-auth/sessions/:token 200 -
cliAuth whoami GET /api/v1/cli-auth/whoami 200 -
cliAuth revoke POST /api/v1/cli-auth/revoke 204 -
me getPreferences GET /api/v1/me/preferences 200 E
me updatePreferences PATCH /api/v1/me/preferences 200 ME
myWorkspaces listMine GET /api/v1/workspaces 200 -
myWorkspaces create POST /api/v1/workspaces 201 IE
myWorkspaces provision POST /api/v1/workspaces/provision 201 IE
oauthConsent getConsent GET /api/v1/oauth/consents/:consentId 200 -
oauthConsent decide POST /api/v1/oauth/consents/:consentId 200 -
registry lookupCompany GET /api/v1/registry/companies/:ico 200 -
themes resolve POST /api/v1/themes/resolve 200 -
notifications list GET /api/v1/notifications 200 -
notifications unreadCount GET /api/v1/notifications/unread-count 200,304 -
notifications markRead POST /api/v1/notifications/:id/read 204 -
notifications markAllRead POST /api/v1/notifications/read-all 200 -
notifications getPreferences GET /api/v1/account/notification-preferences 200 -
notifications updatePreferences PATCH /api/v1/account/notification-preferences 200 -
notifications systemNotices GET /api/v1/system-notices 200 -
notifications listPushDevices GET /api/v1/account/push-devices 200 -
notifications registerPushDevice POST /api/v1/account/push-devices 200 -
notifications revokePushDevice DELETE /api/v1/account/push-devices/:id 204 -
notifications testPushDevice POST /api/v1/account/push-devices/:id/test 200 -
notifications vapidPublicKey GET /api/v1/push/vapid-public-key 200 -
notifications listPersonalWebhooks GET /api/v1/notifications/webhooks 200 -
notifications createPersonalWebhook POST /api/v1/notifications/webhooks 200 -
notifications updatePersonalWebhook PATCH /api/v1/notifications/webhooks/:webhookId 200 -
notifications deletePersonalWebhook DELETE /api/v1/notifications/webhooks/:webhookId 204 -
notifications testPersonalWebhook POST /api/v1/notifications/webhooks/:webhookId/test 200 -
notifications rotatePersonalWebhookSecret POST /api/v1/notifications/webhooks/:webhookId/rotate-secret 200 -
notifications expirePersonalWebhookPreviousSecret POST /api/v1/notifications/webhooks/:webhookId/expire-previous-secret 200 -
notifications listPersonalWebhookDeliveries GET /api/v1/notifications/webhooks/:webhookId/deliveries 200 -
notifications redeliverPersonalWebhookDelivery POST /api/v1/notifications/webhooks/:webhookId/deliveries/:deliveryId/redeliver 200 -
workspaceNotifications getPreferences GET {ws}/notification-preferences 200 -
workspaceNotifications updatePreferences PATCH {ws}/notification-preferences 200 -
workspaceWebhooks listWebhooks GET {ws}/webhooks 200 -
workspaceWebhooks createWebhook POST {ws}/webhooks 200 -
workspaceWebhooks updateWebhook PATCH {ws}/webhooks/:webhookId 200 -
workspaceWebhooks deleteWebhook DELETE {ws}/webhooks/:webhookId 204 -
workspaceWebhooks testWebhook POST {ws}/webhooks/:webhookId/test 200 -
workspaceWebhooks rotateWebhookSecret POST {ws}/webhooks/:webhookId/rotate-secret 200 -
workspaceWebhooks expireWebhookPreviousSecret POST {ws}/webhooks/:webhookId/expire-previous-secret 200 -
workspaceWebhooks listWebhookDeliveries GET {ws}/webhooks/:webhookId/deliveries 200 -
workspaceWebhooks redeliverWebhookDelivery POST {ws}/webhooks/:webhookId/deliveries/:deliveryId/redeliver 200 -
workspace current GET {ws} 200 E
workspace updateIssuingEntity PATCH {ws}/issuing-entity 200 ME
workspace updateSettings PATCH {ws}/settings 200 ME
workspace listBankAccounts GET {ws}/bank-accounts 200 -
workspace createBankAccount POST {ws}/bank-accounts 201 IE
workspace updateBankAccount PUT {ws}/bank-accounts/:bankAccountId 200 ME
workspace removeBankAccount DELETE {ws}/bank-accounts/:bankAccountId 204 M
workspace listSeries GET {ws}/numbering-series 200 -
workspace createSeries POST {ws}/numbering-series 201 I
workspace updateSeries PUT {ws}/numbering-series/:seriesId 200 -
workspace close POST {ws}/close 204 -
team listMembers GET {ws}/members 200 -
team setRole PUT {ws}/members/:userId/role 204 -
team removeMember DELETE {ws}/members/:userId 204 -
team leave POST {ws}/members/me/leave 204 -
team listInvitations GET {ws}/invitations 200 -
team invite POST {ws}/invitations 201 I
team revokeInvitation DELETE {ws}/invitations/:invitationId 204 -
team resendInvitation POST {ws}/invitations/:invitationId/resend 202 -
team transferOwnership POST {ws}/ownership-transfer 204 I
branding getBranding GET {ws}/branding 200 E
branding updateBranding PATCH {ws}/branding 200 ME
branding putImage PUT {ws}/branding/:image 200 -
branding getImage GET {ws}/branding/:image bin -
branding removeImage DELETE {ws}/branding/:image 204 -
branding previewPdf POST {ws}/branding/preview-pdf bin -
apiKeys listApiKeys GET {ws}/api-keys 200 -
apiKeys createApiKey POST {ws}/api-keys 201 -
apiKeys revokeApiKey DELETE {ws}/api-keys/:keyId 204 -
connectedApps listConnectedApps GET {ws}/connected-apps 200 -
connectedApps revokeConnectedApp DELETE {ws}/connected-apps/:grantId 204 -
addressBooks list GET {ws}/address-books 200 -
addressBooks get GET {ws}/address-books/:bookId 200 E
addressBooks create POST {ws}/address-books 201 IE
addressBooks update PUT {ws}/address-books/:bookId 200 ME
addressBooks remove DELETE {ws}/address-books/:bookId 204 M
addressBooks getBackend GET {ws}/contacts-backend 200 -
addressBooks setBackend PUT {ws}/contacts-backend 200 -
addressBooks browse GET {ws}/address-books/:bookId/cards 200 -
addressBooks adopt POST {ws}/address-books/:bookId/cards/adopt 200 IE
addressBooks refresh POST {ws}/contacts/:contactId/refresh 200 -
sync lookups GET {ws}/lookups 200 -
sync changes GET {ws}/changes 200 -
sync subscribeChanges GET {ws}/changes/stream sse -
taxProfile defaults GET {ws}/tax-profile/defaults 200 -
taxProfile get GET {ws}/tax-profile 200 E
taxProfile save PUT {ws}/tax-profile 200 ME
contacts search GET {ws}/contacts 200 -
contacts get GET {ws}/contacts/:contactId 200 E
contacts create POST {ws}/contacts 201 IE
contacts update PUT {ws}/contacts/:contactId 200 ME
contacts fromIco POST {ws}/contacts/from-ico 200 E
contacts archive POST {ws}/contacts/:contactId/archive 204 -
priceList list GET {ws}/price-list-items 200 -
priceList create POST {ws}/price-list-items 201 IE
priceList update PUT {ws}/price-list-items/:itemId 200 ME
priceList archive POST {ws}/price-list-items/:itemId/archive 204 -
documents list GET {ws}/documents 200 -
documents preview POST {ws}/documents/preview 200 -
documents createDraft POST {ws}/documents 201 IE
documents issueFromInput POST {ws}/documents/issue 201 IE
documents get GET {ws}/documents/:documentId 200 E
documents edit PATCH {ws}/documents/:documentId 200 ME
documents discardDraft DELETE {ws}/documents/:documentId 204 M
documents issueDraft POST {ws}/documents/:documentId/issue 200 MIE
documents lock POST {ws}/documents/:documentId/lock 200 E
documents unlock POST {ws}/documents/:documentId/unlock 200 E
documents cancel POST {ws}/documents/:documentId/cancel 200 I
documents correct POST {ws}/documents/:documentId/credit-notes 201 IE
documents issueFinalInvoice POST {ws}/documents/:documentId/final-invoice 201 IE
documents previewSend POST {ws}/documents/:documentId/deliveries/preview 200 -
documents previewFinalInvoice POST {ws}/documents/:documentId/final-invoice/preview 200 -
documents previewCorrection POST {ws}/documents/:documentId/credit-notes/preview 200 -
documents send POST {ws}/documents/:documentId/deliveries 202 I
documents pdf GET {ws}/documents/:documentId/pdf bin -
documents history GET {ws}/documents/:documentId/history 200 -
shareLinks create PUT {ws}/documents/:documentId/share-link 200 -
shareLinks revoke DELETE {ws}/documents/:documentId/share-link 204 -
shareLinks views GET {ws}/documents/:documentId/share-link/views 200 -
payments record POST {ws}/payments 201 I
payments remove POST {ws}/payments/:paymentId/remove 204 -
payments listForDocument GET {ws}/documents/:documentId/payments 200 -
payments listForExpense GET {ws}/expenses/:expenseId/payments 200 -
bankMovements listFeeds GET {ws}/bank-mail/feeds 200 -
bankMovements getFeed GET {ws}/bank-mail/feeds/:bankAccountId 200 -
bankMovements updateFeed PATCH {ws}/bank-mail/feeds/:bankAccountId 200 -
bankMovements rotateFeed POST {ws}/bank-mail/feeds/:bankAccountId/rotate 200 -
bankMovements listInboundLogs GET {ws}/bank-mail/feeds/:bankAccountId/logs 200 -
bankMovements list GET {ws}/bank-movements 200 -
bankMovements get GET {ws}/bank-movements/:movementId 200 E
bankMovements allocate POST {ws}/bank-movements/:movementId/allocate 200 IME
bankMovements ignore POST {ws}/bank-movements/:movementId/ignore 200 ME
bankMovements ignoreRemainder POST {ws}/bank-movements/:movementId/ignore-remainder 200 ME
bankMovements reopen POST {ws}/bank-movements/:movementId/reopen 200 ME
expenses list GET {ws}/expenses 200 -
expenses record POST {ws}/expenses 201 IE
expenses get GET {ws}/expenses/:expenseId 200 E
expenses edit PATCH {ws}/expenses/:expenseId 200 ME
expenses remove DELETE {ws}/expenses/:expenseId 204 M
expenses attach POST {ws}/expenses/:expenseId/attachments 201 -
expenses attachment GET {ws}/expenses/:expenseId/attachments/:attachmentId bin -
expenses detach DELETE {ws}/expenses/:expenseId/attachments/:attachmentId 204 -
templates list GET {ws}/templates 200 -
templates get GET {ws}/templates/:templateId 200 E
templates create POST {ws}/templates 201 IE
templates update PUT {ws}/templates/:templateId 200 ME
templates archive POST {ws}/templates/:templateId/archive 204 -
templates setSchedule PUT {ws}/templates/:templateId/schedule 200 ME
templates removeSchedule DELETE {ws}/templates/:templateId/schedule 200 ME
templates resume POST {ws}/templates/:templateId/resume 200 E
templates runs GET {ws}/templates/:templateId/runs 200 -
templates previewUse POST {ws}/templates/:templateId/preview-use 200 -
templates use POST {ws}/templates/:templateId/documents 201 IE
reports run GET {ws}/reports/:report 200 -
reports export GET {ws}/reports/:report/export bin -
reports dashboard GET {ws}/reports/dashboard 200 -
reports fxRate GET {ws}/fx-rates/:currency 200 -
reports startExport POST {ws}/exports 202 I
reports getExport GET {ws}/exports/:exportId 200 -
reports exportFile GET {ws}/exports/:exportId/file bin -
reports taxExportPreview POST {ws}/tax-exports/:form/preview 200 -
reports taxExport POST {ws}/tax-exports/:form bin -
imports inspect POST {ws}/imports/inspect 200 -
imports prepare POST {ws}/imports/prepare 200 -
imports status POST {ws}/imports/status 200 -
imports execute POST {ws}/imports/execute 200 -
imports startSession POST {ws}/imports/sessions 200 -
imports listSessions GET {ws}/imports/sessions 200 -
imports getSession GET {ws}/imports/sessions/:sessionId 200 -
imports checkSession POST {ws}/imports/sessions/:sessionId/check 200 -
imports resolveSession POST {ws}/imports/sessions/:sessionId/resolve 200 -
imports previewSessionFile POST {ws}/imports/sessions/:sessionId/files/:fileId/preview 200 -
imports replaceSessionFile POST {ws}/imports/sessions/:sessionId/files/:fileId/replace 200 -
imports abandonSession POST {ws}/imports/sessions/:sessionId/abandon 200 -
imports acknowledgeSession POST {ws}/imports/sessions/:sessionId/acknowledge 204 -
`;

interface Row {
  readonly group: string;
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly status: string;
  readonly flags: string;
}
const spec: ReadonlyArray<Row> = Arr.map(Str.split(Str.trim(SPEC), "\n"), (line) => {
  const [group = "", name = "", method = "", path = "", status = "", flags = ""] = Str.split(
    line,
    " ",
  );
  return {
    group,
    name,
    method,
    path: Str.replace("{ws}", "/api/v1/workspaces/:workspaceId")(path),
    status,
    flags,
  };
});

interface Reflected {
  readonly group: string;
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly successes: ReadonlyArray<number>;
  readonly errors: ReadonlyMap<number, ReadonlyArray<Schema.Top>>;
  readonly middleware: ReadonlyArray<string>;
  readonly revisioned: boolean;
  readonly params: ReadonlyArray<string>;
  readonly headers: ReadonlyArray<string>;
}

const keysOf = (schema: Schema.Top | undefined): ReadonlyArray<string> => {
  const ast = schema?.ast;
  return ast !== undefined && SchemaAST.isObjects(ast)
    ? Arr.map(ast.propertySignatures, (p) => String(p.name))
    : [];
};

const reflected: Array<Reflected> = [];
HttpApi.reflect(Api, {
  onGroup: Fn.constVoid,
  onEndpoint: ({ group, endpoint, errors, successes, middleware, mergedAnnotations }) => {
    reflected.push({
      group: group.identifier,
      name: endpoint.identifier,
      method: endpoint.method,
      path: endpoint.path,
      successes: Arr.sort(successes.keys(), Order.Number),
      errors,
      middleware: Arr.map([...middleware], (m) => m.key),
      revisioned: Context.get(mergedAnnotations, Revisioned),
      params: keysOf(endpoint.params),
      headers: keysOf(endpoint.headers),
    });
  },
});

const find = (group: string, name: string): Reflected => {
  const hit = Option.getOrUndefined(
    Arr.findFirst(reflected, (r) => r.group === group && r.name === name),
  );
  if (hit === undefined) throw new Error(`missing ${group}.${name}`);
  return hit;
};

/** Errors declared on the endpoint itself, without middleware-supplied ones. */
const ownErrors = (group: string, name: string): ReadonlyArray<Schema.Top> => {
  let found: ReadonlyArray<Schema.Top> | undefined;
  HttpApi.reflect(Api, {
    onGroup: Fn.constVoid,
    onEndpoint: ({ group: g, endpoint }) => {
      if (g.identifier === group && endpoint.identifier === name) found = [...endpoint.error];
    },
  });
  if (found === undefined) throw new Error(`missing ${group}.${name}`);
  return found;
};

type ErrorSample =
  | Conflict
  | Forbidden
  | Invalid
  | NotFound
  | Unavailable
  | InvalidBotProof
  | OriginRejected
  | PayloadTooLarge
  | PreconditionFailed
  | PreconditionRequired
  | RateLimited
  | Unauthorized;

const hasError = (r: Reflected, status: number, sample: ErrorSample): boolean =>
  Arr.some(r.errors.get(status) ?? [], (schema) => Schema.is(schema)(sample));

describe("Api definition integrity", () => {
  test("has exactly the spec's 31 groups and 189 endpoints", () => {
    expect(new Set(Arr.map(reflected, (r) => r.group)).size).toBe(31);
    expect(reflected.length).toBe(189);
    expect(spec.length).toBe(189);
  });

  test.each(Arr.map(spec, (row) => [`${row.group}.${row.name}`, row] as const))(
    "%s matches method, path and success status",
    (_, row) => {
      const r = find(row.group, row.name);
      expect(`${r.method} ${r.path}`).toBe(`${row.method} ${row.path}`);
      const expected =
        row.status === "bin" || row.status === "sse"
          ? []
          : Arr.map(Str.split(row.status, ","), Number);
      expect(r.successes).toEqual(expected);
    },
  );

  test("endpoint names are unique within a group and method+path is unique", () => {
    const names = Arr.map(reflected, (r) => `${r.group}.${r.name}`);
    expect(new Set(names).size).toBe(names.length);
    const routes = Arr.map(reflected, (r) => `${r.method} ${r.path}`);
    expect(new Set(routes).size).toBe(routes.length);
  });

  test("every path parameter is declared, so HttpApiClient can fill the URL", () => {
    for (const r of reflected) {
      const segments = Arr.map([...Str.matchAll(/:(\w+)/g)(r.path)], (m) => m[1] ?? "");
      expect({
        endpoint: `${r.group}.${r.name}`,
        params: Arr.sort(r.params, Order.String),
      }).toEqual({
        endpoint: `${r.group}.${r.name}`,
        params: Arr.sort(segments, Order.String),
      });
    }
  });

  test("If-Match endpoints take the header and answer 412 and 428", () => {
    for (const row of spec) {
      const r = find(row.group, row.name);
      const ifMatch = Str.includes("M")(row.flags);
      expect([`${row.group}.${row.name}`, r.headers.includes("if-match")]).toEqual([
        `${row.group}.${row.name}`,
        ifMatch,
      ]);
      expect(hasError(r, 412, PreconditionFailed.make({ currentRevision: 3 }))).toBe(ifMatch);
      expect(hasError(r, 428, PreconditionRequired.make({}))).toBe(ifMatch);
    }
  });

  test("Idempotency-Key is accepted exactly where the tables say Idem", () => {
    for (const row of spec) {
      const r = find(row.group, row.name);
      expect([`${row.group}.${row.name}`, r.headers.includes("idempotency-key")]).toEqual([
        `${row.group}.${row.name}`,
        Str.includes("I")(row.flags),
      ]);
    }
  });

  test("Revisioned (ETag) is annotated exactly where the tables say ETag", () => {
    for (const row of spec) {
      expect([`${row.group}.${row.name}`, find(row.group, row.name).revisioned]).toEqual([
        `${row.group}.${row.name}`,
        Str.includes("E")(row.flags),
      ]);
    }
  });

  test("middleware orders authentication, credential checks, and workspace entry", () => {
    // HttpApiBuilder applies an endpoint's middleware in insertion order, each wrapping the
    // previous result, so execution order is the reverse of the reflected (insertion) order.
    const schema = SchemaErrors.key;
    const auth = Authentication.key;
    const guard = EdgeGuard.key;
    const member = WorkspaceMember.key;
    const session = SessionOnly.key;
    const expectations = new Map([
      ["config", [schema]],
      ["botProtection", [schema]],
      ["publicShare", [schema, ShareLinkVisitor.key]],
      ["me", [schema, auth, guard, session]],
      ["myWorkspaces", [schema, auth, guard, session]],
      ["oauthConsent", [schema, auth, guard, session]],
      ["registry", [schema, auth, guard]],
      ["themes", [schema, auth, guard]],
      ["notifications", [schema, auth, guard, session]],
      ["workspaceNotifications", [schema, auth, guard, session, member]],
      ["apiKeys", [schema, auth, guard, session, member]],
      ["connectedApps", [schema, auth, guard, session, member]],
    ]);
    const expectedMiddlewareFor = (r: { readonly group: string; readonly name: string }) => {
      if (r.group === "invitations") {
        return r.name === "accept" ? [schema, auth, guard, session] : [schema];
      }
      if (r.group === "cliAuth") {
        if (r.name === "getSession" || r.name === "decide") return [schema, auth, guard, session];
        if (r.name === "whoami" || r.name === "revoke") return [schema, auth, guard];
        return [schema];
      }
      if (
        r.group === "bankMovements" &&
        (r.name === "listFeeds" ||
          r.name === "getFeed" ||
          r.name === "updateFeed" ||
          r.name === "rotateFeed" ||
          r.name === "listInboundLogs")
      ) {
        return [schema, auth, guard, session, member];
      }
      if (r.group === "imports" && Str.includes("Session")(r.name)) {
        return [schema, auth, guard, session, member];
      }
      return expectations.get(r.group) ?? [schema, auth, guard, member];
    };
    for (const r of reflected) {
      const expected = expectedMiddlewareFor(r);
      const fresh =
        (r.group === "workspace" && r.name === "close") ||
        (r.group === "team" && r.name === "transferOwnership");
      expect([`${r.group}.${r.name}`, [...r.middleware].reverse()]).toEqual([
        `${r.group}.${r.name}`,
        [DeprecationHeaders.key, ...expected, ...(fresh ? [FreshSession.key] : [])],
      ]);
    }
  });

  test("every endpoint answers 422 Invalid for malformed requests (SchemaErrors)", () => {
    const malformed = Invalid.make({ issues: [{ path: [], code: "request.malformed" }] });
    for (const r of reflected) {
      expect([`${r.group}.${r.name}`, hasError(r, 422, malformed)]).toEqual([
        `${r.group}.${r.name}`,
        true,
      ]);
    }
  });

  test("authenticated endpoints inherit 401 from Authentication and 403/429/413 from EdgeGuard", () => {
    for (const r of reflected) {
      const authenticated = r.middleware.includes(Authentication.key);
      expect(r.middleware.includes(EdgeGuard.key)).toBe(authenticated);
      expect(hasError(r, 401, Unauthorized.make({ reason: "missing" }))).toBe(
        authenticated || (r.group === "invitations" && r.name === "accept"),
      );
      if (!authenticated) continue;
      expect(hasError(r, 403, OriginRejected.make({}))).toBe(true);
      expect(hasError(r, 429, RateLimited.make({ retryAfterSeconds: 1 }))).toBe(true);
      expect(hasError(r, 413, PayloadTooLarge.make({ limitBytes: 1 }))).toBe(true);
      if (!r.middleware.includes(WorkspaceMember.key)) continue;
      expect(hasError(r, 404, NotFound.make({ entity: "Workspace", id: "w" }))).toBe(true);
      expect(hasError(r, 403, Forbidden.make({ action: "workspace.read" }))).toBe(true);
      expect(hasError(r, 503, Unavailable.make({ dependency: "database" }))).toBe(true);
    }
  });

  test("Authentication fails only with Unauthorized; EdgeGuard owns the other edge checks", () => {
    const accepts = (errors: ReadonlySet<Schema.Top>, sample: ErrorSample) =>
      Arr.some([...errors], (schema) => Schema.is(schema)(sample));
    const edge = [
      OriginRejected.make({}),
      RateLimited.make({ retryAfterSeconds: 1 }),
      PayloadTooLarge.make({ limitBytes: 1 }),
    ];
    expect(Authentication.error.size).toBe(1);
    expect(accepts(Authentication.error, Unauthorized.make({ reason: "missing" }))).toBe(true);
    expect(Arr.some(edge, (e) => accepts(Authentication.error, e))).toBe(false);
    expect(EdgeGuard.error.size).toBe(3);
    expect(Arr.every(edge, (e) => accepts(EdgeGuard.error, e))).toBe(true);
  });

  test("Idempotency-Key endpoints answer 409 idempotency_mismatch", () => {
    const mismatch = Conflict.make({ reason: "idempotency_mismatch" });
    for (const r of reflected) {
      if (!r.headers.includes("idempotency-key")) continue;
      expect([`${r.group}.${r.name}`, hasError(r, 409, mismatch)]).toEqual([
        `${r.group}.${r.name}`,
        true,
      ]);
    }
  });

  test("core and edge errors carry their statuses on representative endpoints", () => {
    const edit = find("documents", "edit");
    expect(hasError(edit, 404, NotFound.make({ entity: "Document", id: "d" }))).toBe(true);
    expect(
      hasError(edit, 422, Invalid.make({ issues: [{ path: [], code: "request.malformed" }] })),
    ).toBe(true);
    expect(hasError(edit, 409, Conflict.make({ reason: "document_locked" }))).toBe(true);
    expect(hasError(edit, 503, Unavailable.make({ dependency: "database" }))).toBe(true);
    const challenge = find("botProtection", "issueChallenge");
    expect(hasError(challenge, 429, RateLimited.make({ retryAfterSeconds: 5 }))).toBe(true);
    expect(hasError(challenge, 503, Unavailable.make({ dependency: "database" }))).toBe(true);
    expect(hasError(challenge, 400, InvalidBotProof.make({}))).toBe(false);
  });
});

/**
 * The core method each endpoint fronts (packages/domain/src/modules/*.ts) and that method's
 * error channel. `-` marks edge-only endpoints (Better Auth, apps/server services). Forbidden is
 * supplied by WorkspaceMember where it runs; elsewhere the endpoint declares it.
 */
const CORE_ERRORS = `
config.getConfig -
botProtection.issueChallenge -
publicShare.open PublicShareLinks.open NotFound,Unavailable,Forbidden
publicShare.pdf PublicShareLinks.pdf NotFound,Unavailable,Forbidden
publicShare.logo PublicShareLinks.logo NotFound,Unavailable,Forbidden
invitations.peek Workspaces.peekInvitation NotFound,Unavailable
invitations.accept Workspaces.acceptInvitation NotFound,Conflict,Unavailable,Forbidden
cliAuth.start -
cliAuth.poll -
cliAuth.getSession Workspaces.listMine NotFound,Unavailable,Forbidden
cliAuth.decide Workspaces.enter NotFound,Invalid,Unavailable,Forbidden
cliAuth.whoami -
cliAuth.revoke Credentials.revokeCurrentApiKey NotFound,Unavailable,Forbidden
me.getPreferences -
me.updatePreferences -
myWorkspaces.listMine Workspaces.listMine Unavailable,Forbidden
myWorkspaces.create Workspaces.create Invalid,Conflict,Unavailable,Forbidden
myWorkspaces.provision Workspaces.provision Invalid,Conflict,Unavailable,Forbidden
oauthConsent.getConsent Workspaces.listMine Unavailable,Forbidden
oauthConsent.decide Workspaces.enter NotFound,Unavailable,Forbidden
registry.lookupCompany Workspaces.lookupCompany Invalid,NotFound,Unavailable,Forbidden
themes.resolve -
notifications.list Inbox.list Invalid,Unavailable,Forbidden
notifications.unreadCount Inbox.unreadCount Unavailable,Forbidden
notifications.markRead Inbox.markRead NotFound,Unavailable,Forbidden
notifications.markAllRead Inbox.markAllRead Unavailable,Forbidden
notifications.getPreferences Inbox.preferences Unavailable,Forbidden
notifications.updatePreferences Inbox.setPreferences Invalid,Unavailable,Forbidden
notifications.systemNotices -
notifications.listPushDevices PushDevices.list Unavailable,Forbidden
notifications.registerPushDevice PushDevices.register Invalid,Unavailable,Forbidden
notifications.revokePushDevice PushDevices.revoke NotFound,Unavailable,Forbidden
notifications.testPushDevice PushDevices.sendTest NotFound,Unavailable,Forbidden
notifications.vapidPublicKey PushSender Unavailable,Forbidden
notifications.listPersonalWebhooks PersonalWebhooks.list Unavailable,Forbidden
notifications.createPersonalWebhook PersonalWebhooks.create Invalid,Unavailable,Forbidden
notifications.updatePersonalWebhook PersonalWebhooks.update Invalid,NotFound,Unavailable,Forbidden
notifications.deletePersonalWebhook PersonalWebhooks.remove NotFound,Unavailable,Forbidden
notifications.testPersonalWebhook PersonalWebhooks.test NotFound,Unavailable,Forbidden
notifications.rotatePersonalWebhookSecret PersonalWebhooks.rotateSecret Invalid,NotFound,Unavailable,Forbidden
notifications.expirePersonalWebhookPreviousSecret PersonalWebhooks.expirePreviousSecret NotFound,Unavailable,Forbidden
notifications.listPersonalWebhookDeliveries PersonalWebhooks.listDeliveries Invalid,NotFound,Unavailable,Forbidden
notifications.redeliverPersonalWebhookDelivery PersonalWebhooks.redeliver NotFound,Unavailable,Forbidden
workspaceNotifications.getPreferences WorkspaceAlertPreferences.get Unavailable,Forbidden
workspaceNotifications.updatePreferences WorkspaceAlertPreferences.set Invalid,Unavailable,Forbidden
workspaceWebhooks.listWebhooks Webhooks.list Unavailable,Forbidden
workspaceWebhooks.createWebhook Webhooks.create Invalid,Unavailable,Forbidden
workspaceWebhooks.updateWebhook Webhooks.update Invalid,NotFound,Unavailable,Forbidden
workspaceWebhooks.deleteWebhook Webhooks.remove NotFound,Unavailable,Forbidden
workspaceWebhooks.testWebhook Webhooks.test NotFound,Unavailable,Forbidden
workspaceWebhooks.rotateWebhookSecret Webhooks.rotateSecret Invalid,NotFound,Unavailable,Forbidden
workspaceWebhooks.expireWebhookPreviousSecret Webhooks.expirePreviousSecret NotFound,Unavailable,Forbidden
workspaceWebhooks.listWebhookDeliveries Webhooks.listDeliveries Invalid,NotFound,Unavailable,Forbidden
workspaceWebhooks.redeliverWebhookDelivery Webhooks.redeliver NotFound,Unavailable,Forbidden
workspace.current Workspaces.current Unavailable,Forbidden
workspace.updateIssuingEntity Workspaces.updateIssuingEntity Invalid,Conflict,Unavailable,Forbidden
workspace.updateSettings Workspaces.updateSettings Invalid,Conflict,Unavailable,Forbidden
workspace.listBankAccounts Workspaces.current Unavailable,Forbidden
workspace.createBankAccount Workspaces.saveBankAccount Invalid,NotFound,Conflict,Unavailable,Forbidden
workspace.updateBankAccount Workspaces.saveBankAccount Invalid,NotFound,Conflict,Unavailable,Forbidden
workspace.removeBankAccount Workspaces.removeBankAccount Invalid,NotFound,Conflict,Unavailable,Forbidden
workspace.listSeries Workspaces.listSeries Unavailable,Forbidden
workspace.createSeries Workspaces.configureSeries Invalid,NotFound,Conflict,Unavailable,Forbidden
workspace.updateSeries Workspaces.configureSeries Invalid,NotFound,Conflict,Unavailable,Forbidden
workspace.close Workspaces.close Invalid,Unavailable,Forbidden
team.listMembers Workspaces.members Unavailable,Forbidden
team.setRole Workspaces.setRole NotFound,Conflict,Unavailable,Forbidden
team.removeMember Workspaces.setRole NotFound,Conflict,Unavailable,Forbidden
team.leave Workspaces.leave Conflict,Unavailable,Forbidden
team.listInvitations Workspaces.invitations Unavailable,Forbidden
team.invite Workspaces.invite Invalid,Conflict,Unavailable,Forbidden
team.revokeInvitation Workspaces.revokeInvitation NotFound,Unavailable,Forbidden
team.resendInvitation Workspaces.resendInvitation NotFound,Conflict,Unavailable,Forbidden
team.transferOwnership Workspaces.transferOwnership NotFound,Conflict,Unavailable,Forbidden
branding.getBranding Workspaces.current Unavailable,Forbidden
branding.updateBranding Workspaces.updateSettings Invalid,Conflict,Unavailable,Forbidden
branding.previewPdf Workspaces.previewBranding Invalid,Unavailable,Forbidden
branding.putImage Workspaces.setBrandingImage Invalid,Unavailable,Forbidden
branding.getImage Workspaces.brandingImage NotFound,Unavailable,Forbidden
branding.removeImage Workspaces.removeBrandingImage Unavailable,Forbidden
apiKeys.listApiKeys -
apiKeys.createApiKey -
apiKeys.revokeApiKey -
connectedApps.listConnectedApps -
connectedApps.revokeConnectedApp -
documents.list Documents.list Invalid,Unavailable,Forbidden
documents.preview Documents.preview Invalid,NotFound,Unavailable,Forbidden
documents.createDraft Documents.createDraft Invalid,NotFound,Conflict,Unavailable,Forbidden
documents.issueFromInput Documents.issue NotFound,Forbidden,Invalid,Conflict,Unavailable
documents.get Documents.get NotFound,Unavailable,Forbidden
documents.edit Documents.edit NotFound,Forbidden,Invalid,Conflict,Unavailable
documents.discardDraft Documents.discardDraft NotFound,Conflict,Unavailable,Forbidden
documents.issueDraft Documents.issue NotFound,Forbidden,Invalid,Conflict,Unavailable
documents.lock Documents.lock NotFound,Conflict,Unavailable,Forbidden
documents.unlock Documents.unlock NotFound,Conflict,Invalid,Unavailable,Forbidden
documents.cancel Documents.cancel NotFound,Forbidden,Invalid,Conflict,Unavailable
documents.correct Documents.correct NotFound,Forbidden,Invalid,Conflict,Unavailable
documents.issueFinalInvoice Documents.issueFinalInvoice NotFound,Forbidden,Invalid,Conflict,Unavailable
documents.previewSend Documents.previewSend Invalid,NotFound,Conflict,Unavailable,Forbidden
documents.previewFinalInvoice Documents.previewFinalInvoice Invalid,NotFound,Conflict,Unavailable,Forbidden
documents.previewCorrection Documents.previewCorrection Invalid,NotFound,Conflict,Unavailable,Forbidden
documents.send Documents.send NotFound,Conflict,Invalid,Unavailable,Forbidden
documents.pdf Documents.pdf NotFound,Unavailable,Forbidden
documents.history Documents.history NotFound,Unavailable,Forbidden
shareLinks.create PublicShareLinks.create NotFound,Conflict,Unavailable,Forbidden
shareLinks.revoke PublicShareLinks.revoke NotFound,Unavailable,Forbidden
shareLinks.views PublicShareLinks.views Invalid,NotFound,Unavailable,Forbidden
addressBooks.list AddressBooks.list Unavailable,Forbidden
addressBooks.get AddressBooks.get NotFound,Unavailable,Forbidden
addressBooks.create AddressBooks.create Invalid,Conflict,Unavailable,Forbidden
addressBooks.update AddressBooks.update Invalid,NotFound,Conflict,Unavailable,Forbidden
addressBooks.remove AddressBooks.remove Invalid,NotFound,Conflict,Unavailable,Forbidden
addressBooks.getBackend AddressBooks.getBackend Unavailable,Forbidden
addressBooks.setBackend AddressBooks.setBackend Invalid,NotFound,Unavailable,Forbidden
addressBooks.browse AddressBooks.browse Invalid,NotFound,Unavailable,Forbidden
addressBooks.adopt AddressBooks.adopt Invalid,NotFound,Conflict,Unavailable,Forbidden
addressBooks.refresh AddressBooks.refresh Invalid,NotFound,Unavailable,Forbidden
sync.lookups Workspaces.current+Workspaces.listSeries+Templates.list+TaxProfiles.defaults+TaxProfiles.get Unavailable
sync.changes Sync.changes Invalid,Unavailable,Forbidden
sync.subscribeChanges Sync.changes Invalid,Unavailable,Forbidden
taxProfile.defaults TaxProfiles.defaults Unavailable,Forbidden
taxProfile.get TaxProfiles.get Unavailable,Forbidden
taxProfile.save TaxProfiles.save Invalid,Conflict,Unavailable,Forbidden
contacts.search Contacts.search Invalid,Unavailable,Forbidden
contacts.get Contacts.get NotFound,Unavailable,Forbidden
contacts.create Contacts.save Invalid,NotFound,Conflict,Unavailable,Forbidden
contacts.update Contacts.save Invalid,NotFound,Conflict,Unavailable,Forbidden
contacts.fromIco Contacts.fromIco Invalid,NotFound,Unavailable,Forbidden
contacts.archive Contacts.archive NotFound,Unavailable,Forbidden
priceList.list PriceList.list Unavailable,Forbidden
priceList.create PriceList.save Invalid,NotFound,Conflict,Unavailable,Forbidden
priceList.update PriceList.save Invalid,NotFound,Conflict,Unavailable,Forbidden
priceList.archive PriceList.archive NotFound,Unavailable,Forbidden
payments.record Payments.record NotFound,Forbidden,Invalid,Conflict,Unavailable
payments.remove Payments.remove NotFound,Conflict,Invalid,Unavailable,Forbidden
payments.listForDocument Payments.listFor NotFound,Unavailable,Forbidden
payments.listForExpense Payments.listFor NotFound,Unavailable,Forbidden
bankMovements.listFeeds BankMovements.listFeeds Unavailable,Forbidden
bankMovements.getFeed BankMovements.getFeed NotFound,Unavailable,Forbidden
bankMovements.updateFeed BankMovements.updateFeed NotFound,Invalid,Conflict,Unavailable,Forbidden
bankMovements.rotateFeed BankMovements.rotateFeed NotFound,Invalid,Conflict,Unavailable,Forbidden
bankMovements.listInboundLogs BankMovements.listInboundLogs NotFound,Invalid,Unavailable,Forbidden
bankMovements.list BankMovements.list Invalid,Unavailable,Forbidden
bankMovements.get BankMovements.get NotFound,Unavailable,Forbidden
bankMovements.allocate BankMovements.allocate NotFound,Forbidden,Invalid,Conflict,Unavailable
bankMovements.ignore BankMovements.ignore NotFound,Invalid,Conflict,Unavailable,Forbidden
bankMovements.ignoreRemainder BankMovements.ignoreRemainder NotFound,Invalid,Conflict,Unavailable,Forbidden
bankMovements.reopen BankMovements.reopen NotFound,Invalid,Conflict,Unavailable,Forbidden
expenses.list Expenses.list Invalid,Unavailable,Forbidden
expenses.record Expenses.record Invalid,NotFound,Conflict,Unavailable,Forbidden
expenses.get Expenses.get NotFound,Unavailable,Forbidden
expenses.edit Expenses.edit NotFound,Invalid,Conflict,Unavailable,Forbidden
expenses.remove Expenses.remove NotFound,Conflict,Unavailable,Forbidden
expenses.attach Expenses.attach NotFound,Invalid,Unavailable,Forbidden
expenses.attachment Expenses.attachment NotFound,Unavailable,Forbidden
expenses.detach Expenses.detach NotFound,Unavailable,Forbidden
templates.list Templates.list Unavailable,Forbidden
templates.get Templates.get NotFound,Unavailable,Forbidden
templates.create Templates.save Invalid,NotFound,Conflict,Unavailable,Forbidden
templates.update Templates.save Invalid,NotFound,Conflict,Unavailable,Forbidden
templates.archive Templates.archive NotFound,Unavailable,Forbidden
templates.setSchedule Templates.schedule Invalid,NotFound,Conflict,Unavailable,Forbidden
templates.removeSchedule Templates.schedule Invalid,NotFound,Conflict,Unavailable,Forbidden
templates.resume Templates.resume NotFound,Conflict,Unavailable,Forbidden
templates.runs Templates.runs Invalid,NotFound,Unavailable,Forbidden
templates.previewUse Templates.previewUse Invalid,NotFound,Conflict,Unavailable,Forbidden
templates.use Templates.use NotFound,Forbidden,Invalid,Conflict,Unavailable
reports.dashboard Reports.dashboard Invalid,Unavailable,Forbidden
reports.run Reports.run Invalid,Unavailable,Forbidden
reports.export Reports.export Invalid,Unavailable,Forbidden
reports.fxRate Reports.fxRate Invalid,Unavailable,Forbidden
reports.startExport Reports.startExport Conflict,Unavailable,Forbidden
reports.getExport Reports.getExport NotFound,Unavailable,Forbidden
reports.exportFile Reports.exportFile NotFound,Conflict,Unavailable,Forbidden
reports.taxExportPreview Reports.taxExportPreview Invalid,Unavailable,Forbidden
reports.taxExport Reports.taxExportFile Invalid,Unavailable,Forbidden
imports.inspect Imports.inspect Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.prepare Imports.prepare Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.status Imports.status Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.execute Imports.execute Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.startSession ImportSessions.startSession Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.listSessions ImportSessions.listSessions Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.getSession ImportSessions.getSession Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.checkSession ImportSessions.checkSession Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.resolveSession ImportSessions.resolveSession Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.previewSessionFile ImportSessions.previewSessionFile Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.replaceSessionFile ImportSessions.replaceSessionFile Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.abandonSession ImportSessions.abandonSession Invalid,NotFound,Conflict,Unavailable,Forbidden
imports.acknowledgeSession ImportSessions.acknowledgeSession Invalid,NotFound,Conflict,Unavailable,Forbidden
`;

describe("endpoints declare their core method's errors", () => {
  const samples = new Map<string, readonly [number, ErrorSample]>([
    ["NotFound", [404, NotFound.make({ entity: "Document", id: "d" })]],
    ["Invalid", [422, Invalid.make({ issues: [{ path: [], code: "request.malformed" }] })]],
    ["Conflict", [409, Conflict.make({ reason: "illegal_transition" })]],
    ["Unavailable", [503, Unavailable.make({ dependency: "database" })]],
    ["Forbidden", [403, Forbidden.make({ action: "workspace.read" })]],
  ]);
  const rows = Arr.map(Str.split(Str.trim(CORE_ERRORS), "\n"), (line) => {
    const [id = "", method = "", tags = ""] = Str.split(line, " ");
    const errorTags: ReadonlyArray<string> = tags === "" ? [] : Str.split(tags, ",");
    return [id, method, errorTags] as const;
  });

  test("the table covers every endpoint", () => {
    expect<ReadonlyArray<string>>(
      Arr.sort(
        Arr.map(rows, ([id]) => id),
        Order.String,
      ),
    ).toEqual(
      Arr.sort(
        Arr.map(reflected, (r) => `${r.group}.${r.name}`),
        Order.String,
      ),
    );
  });

  test.each(rows)("%s (%s)", (id, _method, tags) => {
    const [group = "", name = ""] = Str.split(id, ".");
    const r = find(group, name);
    const member = r.middleware.includes(WorkspaceMember.key);
    const own = ownErrors(group, name);
    for (const tag of tags) {
      if (tag === "Forbidden" && member) continue;
      const sample = samples.get(tag);
      if (sample === undefined) throw new Error(`no sample for ${tag}`);
      const [status, value] = sample;
      expect([tag, Arr.some(own, (schema) => Schema.is(schema)(value))]).toEqual([tag, true]);
      expect([tag, hasError(r, status, value)]).toEqual([tag, true]);
    }
  });
});

describe("request codecs on endpoints", () => {
  const documents = Api.groups.documents.endpoints;
  const query = documents.list.query;
  if (query === undefined) throw new Error("documents.list has no query schema");
  const decodeQuery = Fn.flow(decodeReflectedSchema(query), Effect.runSync);

  test("list query decodes string-encoded filters and paging", () => {
    expect(decodeQuery({ overdue: "true", limit: "20", kind: "invoice" })).toEqual({
      overdue: true,
      limit: 20,
      kind: "invoice",
    });
  });

  test("list query rejects limit outside 1..100 and non-integers", () => {
    for (const limit of ["0", "101", "1.5", "x"]) {
      expect(() => decodeQuery({ limit })).toThrow();
    }
  });

  test("If-Match header accepts only strong revision tags", () => {
    const headers = documents.edit.headers;
    if (headers === undefined) throw new Error("documents.edit has no headers schema");
    const decodeHeaders = Fn.flow(decodeReflectedSchema(headers), Effect.runSync);
    expect(decodeHeaders({ "if-match": '"7"' })).toEqual({ "if-match": '"7"' });
    for (const tag of ['W/"7"', "*", "7", '"07"']) {
      expect(() => decodeHeaders({ "if-match": tag })).toThrow();
    }
  });
});

describe("conditional GET declarations", () => {
  test.each([
    ["contacts", "search"],
    ["priceList", "list"],
    ["expenses", "list"],
    ["documents", "list"],
    ["bankMovements", "list"],
    ["sync", "changes"],
  ] as const)("%s.%s declares NotModified and optional if-none-match header", (group, name) => {
    const r = find(group, name);
    const notModified = NotModified.make();
    expect(Arr.some(r.errors.get(304) ?? [], (schema) => Schema.is(schema)(notModified))).toBe(
      true,
    );
    expect(r.headers).toContain("if-none-match");
  });
});
