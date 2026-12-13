import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import { API_PREFIX } from "../../api";
import { API_KEY_PREFIX } from "../../api-key";
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from "../../http";
import { RATE_LIMITS, rateLimitText, restQuotaGuide } from "../../rateLimits";
import { REST_API_POLICY_PATH, restApiPolicy } from "../../versioning";
import { c, code, type DocPage, list, note, p, section, table } from "../model";

const errorExample = `{
  "_tag": "PreconditionFailed",
  "code": "PreconditionFailed",
  "message": "The request precondition failed.",
  "hint": "Reload the resource and retry."
}`;

const updateExample = `curl -X PUT "$KVITBIT_BASE_URL/api/v1/workspaces/$WORKSPACE_ID/contacts/$CONTACT_ID" \\
  -H "Authorization: Bearer $KVITBIT_API_KEY" \\
  -H 'If-Match: "3"' \\
  -H "Content-Type: application/json" \\
  -d @contact.json`;

const createExample = `curl -X POST "$KVITBIT_BASE_URL/api/v1/workspaces/$WORKSPACE_ID/contacts" \\
  -H "Authorization: Bearer $KVITBIT_API_KEY" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -H "Content-Type: application/json" \\
  -d @contact.json`;

export const apiDoc: DocPage = {
  id: "api",
  path: REST_API_POLICY_PATH,
  mirror: `${REST_API_POLICY_PATH}.md`,
  navTitle: "REST API",
  title: "Kvitbit REST API reference",
  description:
    "Use the Kvitbit REST API to manage invoices and expenses. Find the OpenAPI specification, request rules, pagination, retries, rate limits and versioning policy.",
  blocks: [
    p(
      `The REST API lives under ${c(API_PREFIX)} and exchanges JSON. The [OpenAPI 3.1 document](${API_PREFIX}/openapi.json) describes every operation, and the [interactive reference](${API_PREFIX}/docs) renders it. Kvitbit publishes no SDK: generate a client from the OpenAPI document.`,
    ),
    section("Authentication", [
      p(
        `Send a workspace API key as a bearer token: ${c(`Authorization: Bearer ${API_KEY_PREFIX}<key id>_<secret>`)}. The key's scopes decide which operations it may call. The [authentication guide](/docs/auth) covers keys, scopes, and OAuth.`,
      ),
      p(
        "Some operations accept only a signed-in session, so an API key cannot call them. Examples: listing your workspaces, managing API keys, connected apps, and webhooks, and your own account and notifications.",
      ),
    ]),
    section("Requests and responses", [
      list([
        `Request bodies and query strings are strict: an unknown or malformed field fails with HTTP 422 and the ${c("Invalid")} error, which lists each failing path.`,
        "Responses can gain fields within a major version. Ignore fields you do not know.",
        `Workspace paths take the workspace ID, for example ${c(`${API_PREFIX}/workspaces/<workspace id>/documents`)}. The app's ${c("/w/<workspace-slug>")} paths use the slug instead.`,
      ]),
    ]),
    section("Paging", [
      p(
        `List operations return ${c('{"items": [...], "nextCursor": "..."}')}. Pass ${c("nextCursor")} as the ${c("cursor")} query parameter to read the next page. ${c("nextCursor")} is ${c("null")} on the last page. ${c("limit")} takes 1 to ${PAGE_LIMIT_MAX} and defaults to ${PAGE_LIMIT_DEFAULT}. A cursor is bound to the filters it came from, so keep them unchanged while you page.`,
      ),
    ]),
    section("Concurrency and retries", [
      p(
        `Records with a ${c("revision")} return it in the ${c("ETag")} header, for example ${c('"3"')}. Send it back in ${c("If-Match")} to update, delete, or issue the record. If someone changed the record since you read it, the write fails with HTTP 412 and nothing is overwritten. Operations that require ${c("If-Match")} answer HTTP 428 without it.`,
      ),
      code("sh", updateExample),
      p(
        `When recording a payment, you can send the document or expense ETag in ${c("If-Match")}. If the Proforma already has a Final Invoice, a matching Proforma tag returns HTTP 409. Submit the payment against the Final Invoice with its own ETag. Without the header, payments on that Proforma still go to the Final Invoice automatically.`,
      ),
      p(
        `A create or issue request can carry ${c("Idempotency-Key")}: 8 to 128 letters, digits, ${c("-")} or ${c("_")}, such as a UUID. Repeat the request with the same key within 24 hours, and the server answers with the first result instead of acting again.`,
      ),
      code("sh", createExample),
    ]),
    section("Errors", [
      p(
        `Errors use one JSON envelope. ${c("_tag")} and ${c("code")} name the error, ${c("message")} explains it, and the optional ${c("hint")} suggests a fix.`,
      ),
      code("json", errorExample),
    ]),
    section("Rate limits", [
      p(`${restQuotaGuide} A rejected CardDAV request gets HTTP 503 with \`Retry-After\`.`),
      table(
        ["Requests", "Limit", "Counted per", "Rejected with"],
        Arr.map(Rec.values(RATE_LIMITS), (limit) => [
          limit.applies,
          rateLimitText(limit),
          limit.per,
          `HTTP ${limit.status}`,
        ]),
      ),
      note(
        "Sign-in, sign-up, and other `/api/auth/*` endpoints have their own limits, enforced by the authentication server.",
      ),
    ]),
    section(
      "Versioning and deprecation",
      Arr.map(restApiPolicy, (paragraph) => p(paragraph)),
    ),
  ],
};
