# MCP Streamable HTTP Sessions, SSE Resumability, Resource Subscriptions, and Dual-Signature Webhook Rotation

**Read 2026-12-18 (Wayfinder Research Ticket #822).** Primary sources checked directly: MCP Streamable HTTP Transport specifications (`2025-03-26`, `2025-06-18`, `2025-11-25`), MCP `2025-11-25` Resources specification, Security Best Practices, Changelog, and TypeScript schemas (`schema/{2025-03-26,2025-06-18,2025-11-25}/schema.ts`), `@modelcontextprotocol/sdk` (`v1.x`) client and Web-Standard server transports, WHATWG HTML Server-Sent Events (§9.2), RFC 9110, Standard Webhooks v1.0.0 specification and JS reference implementation, Stripe Webhooks docs and `stripe-node` (`src/Webhooks.ts`), Svix docs, GitHub webhook docs, and Google Cloud Run request-timeout docs. Cross-checked against Kvitbit's current code in `apps/server/src/mcp/{transport,routes,resources}.ts`, `docs/design/http-mcp-contracts.md`, `docs/adr/0011-digests-quiet-hours-webhooks.md`, `packages/api-contract/src/webhooks.ts`, `packages/api-contract/src/docs/pages/webhooks.ts`, `packages/adapters/src/webhook/sign.ts`, and `packages/adapters/test/webhook/sign.parity.test.ts`.

---

## 1. MCP Streamable HTTP (`2025-11-25`, `2025-06-18`, `2025-03-26`)

### 1.1 Transport changes across the three supported revisions

Kvitbit currently supports `2025-11-25`, `2025-06-18`, and `2025-03-26` (default when `MCP-Protocol-Version` is absent; unsupported values return HTTP `400`).

| Area | `2025-03-26` | `2025-06-18` | `2025-11-25` |
|---|---|---|---|
| JSON-RPC batching on `POST` | Allowed | **Removed** (single message only) | Single message only |
| `MCP-Protocol-Version` header | Not defined | **Added** (MUST on post-init requests; absent -> assume `2025-03-26`; unsupported -> `400`) | Unchanged |
| Invalid `Origin` status code | MUST validate (code unspecified) | MUST validate (code unspecified) | MUST return **`403 Forbidden`** (PR #1439) |
| Session header spelling in spec | `Mcp-Session-Id` | `Mcp-Session-Id` | `MCP-Session-Id` (HTTP field names are case-insensitive per RFC 9110 §5.1) |
| SSE priming event & `retry:` polling disconnect | Not defined | Not defined | **Added** (SEP-1699, Issue #1847): `id:` + empty `data:` priming event, `retry:` before server-initiated disconnect, GET stream polling & resumption |
| Resource subscriptions schema | `SubscribeRequest`, `UnsubscribeRequest`, `ResourceUpdatedNotification` | Identical wire shape | Identical wire shape (refactored into standalone `*Params` interfaces, SEP-1319) |

### 1.2 `MCP-Session-Id` header rules, status codes, and stateless backward compatibility

#### Header format and assignment (all three revisions, Session Management §1–5)

- **On `initialize` response (`POST /mcp`):** The server **MAY** assign a session ID by returning `MCP-Session-Id` (or `Mcp-Session-Id`) on the HTTP response containing `InitializeResult`.
  - **Entropy:** **SHOULD** be globally unique and cryptographically secure (CSPRNG UUIDv4, 256-bit base64url token, JWT, or cryptographic hash). Avoid sequential IDs or bare UUIDv7 timestamps.
  - **Character set (MUST):** Visible ASCII only, `0x21` (`!`) through `0x7E` (`~`) inclusive (`/^[\x21-\x7E]+$/`). No spaces (`0x20`), tabs, control characters, or non-ASCII bytes.
  - **CORS note:** If browser clients connect cross-origin, `Access-Control-Expose-Headers` must include `MCP-Session-Id` (and `MCP-Protocol-Version`), and `Access-Control-Allow-Headers` must include `MCP-Session-Id`, `MCP-Protocol-Version`, and `Last-Event-ID`.
- **On subsequent `POST /mcp`, `GET /mcp`, `DELETE /mcp`:** Once a server returns `MCP-Session-Id` during initialization, the client **MUST** send it on every subsequent HTTP request, including `notifications/initialized` immediately after `initialize`. The official TypeScript SDK also echoes `mcp-session-id` on subsequent responses (optional per spec, harmless).
- **Security binding (`2025-11-25` Security Best Practices — Session Hijacking):**
  - Servers **MUST** authenticate every inbound request independently and **MUST NOT** treat `MCP-Session-Id` as an authentication token.
  - Servers **SHOULD** bind every session to the authenticated principal (in Kvitbit: `(grantId, userId, workspaceId)` derived from `PrincipalResolver.fromMcpBearer`). If a valid Bearer token presents a session ID owned by another grant/user/workspace, return **`404 Not Found`** so the server never leaks whether a session ID exists for another principal.

#### HTTP status codes

| Condition | HTTP Status | Spec rule & rationale |
|---|---|---|
| Unknown, expired, terminated, malformed, or cross-grant `MCP-Session-Id` on `POST` / `GET` / `DELETE` | **`404 Not Found`** | **MUST** (Session Management §3). Signals client to re-run `InitializeRequest` **without** `MCP-Session-Id` (§4). Body may be a JSON-RPC error (`id: null`, code `-32001` or `-32000`). |
| Missing `MCP-Session-Id` on a request that requires a session | **`400 Bad Request`** | **SHOULD** (Session Management §2). Applies to `GET /mcp`, `DELETE /mcp`, `POST` `resources/subscribe`, and `POST` `resources/unsubscribe`. |
| `POST` `initialize` carrying an already-active `MCP-Session-Id` | **`400 Bad Request`** (or ignore & mint fresh) | Official TS SDK returns `400` (`-32600`, "Server already initialized") when a session ID is already active. Note: if a buggy client retries `initialize` with an *expired* session ID, ignoring the stale header and minting a fresh session avoids an infinite 404 re-init loop. |
| Missing/invalid/revoked OAuth Bearer token | **`401 Unauthorized`** | Checked before session lookup (existing Kvitbit rule A1, with `WWW-Authenticate`). |

#### Stateless backward compatibility (client never sends `MCP-Session-Id`)

The spec makes session issuance **MAY** and makes the `400` check conditional on *"Servers that require a session ID"*. Kvitbit can preserve full backward compatibility with existing stateless callers (curl scripts, tests, clients that omit `MCP-Session-Id` or skip `initialize`) via a **hybrid session policy**:

- **`initialize` (`POST /mcp`):** Always mints and returns `MCP-Session-Id` bound to `(grantId, userId, workspaceId)`.
- **Stateless `POST /mcp` methods** (`ping`, `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`, `resources/read`, client notifications such as `notifications/initialized`):
  - If `MCP-Session-Id` is **present**: validate format, existence, expiry, and grant binding (`404` on mismatch/expiry); touch `last_seen_at` on success.
  - If `MCP-Session-Id` is **absent**: allow stateless execution exactly as today.
- **Stateful operations (`GET /mcp`, `DELETE /mcp`, `POST` `resources/subscribe`, `POST` `resources/unsubscribe`):**
  - Require `MCP-Session-Id`: absent -> **`400 Bad Request`**; unknown/expired/wrong-grant -> **`404 Not Found`**.

### 1.3 `GET /mcp` SSE stream, priming event, `Last-Event-ID` resumability, and `DELETE /mcp`

#### `GET /mcp` and `Accept: text/event-stream` (`405` vs `406`)

- **Spec (`Listening for Messages from the Server` §1–3, all revisions):**
  - The client **MUST** include an `Accept` header listing `text/event-stream`.
  - The server **MUST** either return `Content-Type: text/event-stream` or return **`405 Method Not Allowed`** to indicate that the server does not offer an SSE stream at this endpoint.
  - Note: `@modelcontextprotocol/sdk` `StreamableHTTPClientTransport` automatically issues `GET /mcp` with `Accept: text/event-stream` immediately after receiving `202 Accepted` for `notifications/initialized`, and silently treats `405` as "server does not push" without firing `onerror`.
- **When SSE IS enabled on `GET /mcp` and `Accept` lacks `text/event-stream`:** Return **`406 Not Acceptable`** (RFC 9110 §15.5.7), **not** `405`. Returning `405` would mislead MCP clients into thinking `GET /mcp` is unsupported altogether. This matches `@modelcontextprotocol/sdk` (`WebStandardStreamableHTTPServerTransport.handleGetRequest`: checks `acceptHeader?.includes('text/event-stream')`, else returns `406` with JSON-RPC `-32000`). Rejecting missing `Accept`, `Accept: text/html`, and `Accept: application/json` with `406` also prevents browsers, bots, and health checks from holding open 240-second SSE connections.
- **Required/recommended SSE response headers:**
  ```http
  Content-Type: text/event-stream
  Cache-Control: no-cache, no-transform
  X-Accel-Buffering: no
  MCP-Session-Id: <session-id>
  ```
  Send periodic SSE comment keep-alives (`: keepalive\n\n`, every 20–30 s) so load balancers and proxies do not drop idle streams before Kvitbit's intentional close window.
- **What may be sent on `GET /mcp`:** Only server-initiated JSON-RPC requests and notifications (e.g., `notifications/resources/updated`). The server **MUST NOT** send JSON-RPC responses on a standalone `GET` stream unless resuming a POST-originated stream (which does not apply when `POST /mcp` is JSON-only).

#### Priming event and version gating (`2025-11-25` only)

- **Spec (`2025-11-25`, `Sending Messages` §6 & `Listening for Messages` §4; SEP-1699):**
  - When opening an SSE stream with resumability enabled, the server **SHOULD** immediately emit a priming event consisting of an `id:` field, an empty `data:` field, and optionally a `retry:` field (milliseconds):
    ```text
    id: <event-id>
    retry: 2000
    data: 

    ```
  - **Why empty `data:` is required by WHATWG SSE (§9.2.6):** In standard SSE parsing, an event block with *no* `data:` line updates `lastEventId` internally but discards the event without dispatching a `MessageEvent`; many JS SSE parsers (including `eventsource-parser` used by `@modelcontextprotocol/sdk`) only surface `event.id` to user code when at least one `data:` line is present. An empty `data: ` line appends a single LF, which step 3 strips to `""`, delivering `{ id: "<event-id>", data: "" }`.
  - **CRITICAL BACKWARD-COMPATIBILITY GOTCHA:** Clients implementing **`2025-03-26` or `2025-06-18`** (older SDKs) often did not ignore `event.data === ""` and passed `""` directly to `JSON.parse()`, throwing parse errors! The official MCP TypeScript SDK explicitly gates priming events on `protocolVersion >= '2025-11-25'` (`writePrimingEvent` in `webStandardStreamableHttp.ts`).
  - **Rule for Kvitbit:**
    - Send the `id:` + `retry:` + empty `data:` priming event **only** when the negotiated / `MCP-Protocol-Version` header version is `>= 2025-11-25`.
    - For `2025-06-18` and `2025-03-26` clients: omit the empty-data priming event; attach `id:` to real `notifications/resources/updated` events (`event: message\nid: <id>\ndata: <json>\n\n`), and emit a standalone `retry: <ms>\n\n` block (which updates the SSE reconnection timer per WHATWG §9.2.6 without dispatching an empty `MessageEvent`) before closing cleanly.

#### `Last-Event-ID` resumability across Cloud Run disconnects (~240 s close vs 300 s limit)

Cloud Run enforces a default **300-second** HTTP request timeout (configurable up to 3,600 s, after which Cloud Run forcefully terminates the stream with `504`). Closing cleanly at **~240 seconds** (e.g., 240 s + small random jitter to avoid synchronized reconnect storms) fits comfortably inside the 300 s limit and works cleanly with `2025-11-25` polling semantics:

1. **Event ID design (`Resumability and Redelivery` §1):**
   - Event IDs **MUST** be unique across all streams within the session and **SHOULD** encode stream identity so the server can map `Last-Event-ID` back to its stream (e.g., `s:<seq>` for a session's single standalone notification stream, or `<streamId>:<seq>` with monotonically increasing `seq` persisted per session).
2. **Graceful server-initiated close at ~240 s (`2025-11-25`, `Listening` §4):**
   - Before ending the response body, write `retry: <ms>\n\n` (e.g., `1000`–`3000` ms, or include `retry:` in the priming event and refresh it before closing). The `2025-11-25` spec states the client **MUST** respect `retry:` (in ms) before reconnecting.
   - Close the stream cleanly (HTTP EOF / chunked terminator, not an abrupt error/reset).
   - Both `@modelcontextprotocol/sdk` (`_handleSseStream`) and compliant `2025-11-25` clients detect EOF on a GET stream, wait `retry` ms, and immediately open a new `GET /mcp` with `MCP-Session-Id` and `Last-Event-ID: <last-seen-id>`.
3. **Replay semantics on `GET /mcp` with `Last-Event-ID` (`Resumability and Redelivery` §2):**
   - Replay only events with `seq > lastEventSeq` belonging to that same session and stream, then seamlessly stay open for live events (closing again after ~240 s).
   - **MUST NOT** replay events from another stream or another session.
   - **De-duplication race:** Subscribe to live notifications *before* reading the replay buffer, and skip any live event whose `seq <= maxReplayedSeq` (the same `replayedEventIds` guard used in `@modelcontextprotocol/sdk`).
   - **Multi-instance Cloud Run requirement:** A client's `GET /mcp` reconnect can hit a **different Cloud Run instance** than the instance that handled `initialize`, `resources/subscribe`, or the previous `GET /mcp`. Therefore, sessions, resource subscriptions, and the bounded event replay log **must live in shared storage (Postgres)**, not in-process memory.
   - **Concurrent `GET /mcp` connections (`Multiple Connections` §1–2):** The spec forbids broadcasting the same message to multiple concurrent streams. On Cloud Run, a client reconnecting after a network drop can arrive at Instance B before Instance A notices TCP FIN. Rather than unconditionally rejecting with `409 Conflict` (which can stall a legitimate reconnect until the stale socket times out), a single-stream-per-session design can either replace/supersede the older stream connection (closing the old reader when its lease/generation is superseded) or enforce `409` only when an actively-heartbeating duplicate stream exists. Superseding by generation ID avoids false `409` lockouts during mobile/NAT handoffs while still guaranteeing each notification goes to at most one stream.
   - **Expired or evicted `Last-Event-ID` cursor:** If `Last-Event-ID` is syntactically invalid or belongs to a different session, return `400` (or `404` for wrong session). If it is a valid older cursor whose events have already been pruned by retention TTL (e.g., client slept for 30 minutes), do **not** trap the client in a permanent `400` error loop: emit a synthetic `notifications/resources/updated` for each currently subscribed URI (forcing a safe refresh via `resources/read`) and advance to a fresh cursor. Because `notifications/resources/updated` is a pure invalidation signal, coalescing/re-signaling is lossless.

#### `DELETE /mcp` response status

- **Spec (`Session Management` §5, all revisions):** Clients **SHOULD** send `DELETE /mcp` with `MCP-Session-Id` to terminate a session. The server **MAY** respond `405 Method Not Allowed` if client-initiated termination is disabled.
- **When termination is supported:** The spec does not mandate a specific `2xx` code. Under RFC 9110 §9.3.5, **`204 No Content`** (empty body) or **`200 OK`** (empty body, used by `@modelcontextprotocol/sdk` server line 1013) are both valid. `@modelcontextprotocol/sdk` client (`terminateSession`) checks `!response.ok && response.status !== 405`, so both `200` and `204` work identically across clients. **`204 No Content`** is the cleanest HTTP choice for an empty response.
- **Error cases on `DELETE /mcp`:**
  - Missing `MCP-Session-Id` -> `400 Bad Request`.
  - Unknown, already-terminated, or cross-grant `MCP-Session-Id` -> `404 Not Found`.
  - On success: delete session + subscriptions + replay rows, signal any active `GET /mcp` SSE stream for that session to close, and return `204 No Content`. Subsequent requests with that `MCP-Session-Id` must return `404 Not Found`.

### 1.4 Resource subscriptions: exact JSON-RPC schemas and error codes

#### Capabilities declaration (`initialize` result)

```json
{
  "capabilities": {
    "tools": { "listChanged": false },
    "resources": {
      "subscribe": true,
      "listChanged": false
    }
  }
}
```
(`subscribe` and `listChanged` are independent booleans per `2025-11-25/server/resources.mdx`; Kvitbit's 4 static resources do not change dynamically, so `listChanged: false` remains accurate.)

#### Exact JSON-RPC message schemas (`schema/2025-11-25/schema.ts`, identical wire shape in `2025-06-18` and `2025-03-26`)

1. **`resources/subscribe`** (Client -> Server request; `SubscribeRequest` -> `EmptyResult`):
   ```json
   // Request
   {
     "jsonrpc": "2.0",
     "id": 4,
     "method": "resources/subscribe",
     "params": {
       "uri": "kvitbit://documents/0193a1c2-5b3a-7c40-a1d2-e3f4a5b6c7d8"
     }
   }
   // Success response (EmptyResult: `{}` with optional `_meta`)
   {
     "jsonrpc": "2.0",
     "id": 4,
     "result": {}
   }
   ```
   - `params` extends `ResourceRequestParams` (`{ uri: string; _meta?: { [key: string]: unknown } }`, `@format uri`).
   - Re-subscribing to an already-subscribed URI in the same session should be **idempotent** (return `{}`).

2. **`resources/unsubscribe`** (Client -> Server request; `UnsubscribeRequest` -> `EmptyResult`):
   ```json
   // Request
   {
     "jsonrpc": "2.0",
     "id": 5,
     "method": "resources/unsubscribe",
     "params": {
       "uri": "kvitbit://documents/0193a1c2-5b3a-7c40-a1d2-e3f4a5b6c7d8"
     }
   }
   // Success response (EmptyResult)
   {
     "jsonrpc": "2.0",
     "id": 5,
     "result": {}
   }
   ```
   - Unsubscribing a URI that is not currently subscribed should be **idempotent** (return `{}`), unless `params.uri` itself is malformed (`-32602`).

3. **`notifications/resources/updated`** (Server -> Client notification; `ResourceUpdatedNotification`, no `id`):
   ```json
   {
     "jsonrpc": "2.0",
     "method": "notifications/resources/updated",
     "params": {
       "uri": "kvitbit://documents/0193a1c2-5b3a-7c40-a1d2-e3f4a5b6c7d8"
     }
   }
   ```
   - Carries **only** `{ uri }` (plus optional `_meta`), never resource contents; the client calls `resources/read` to fetch fresh state.
   - Schema JSDoc explicitly notes: *"This should only be sent if the client previously sent a `resources/subscribe` request."* And *"This might be a sub-resource of the one that the client actually subscribed to."*
   - SSE wire framing on `GET /mcp`:
     ```text
     event: message
     id: <event-id>
     data: {"jsonrpc":"2.0","method":"notifications/resources/updated","params":{"uri":"kvitbit://documents/..."}}

     ```

#### Error codes for `resources/subscribe` and `resources/unsubscribe`

The MCP `resources.mdx` spec defines `-32002` (`Resource not found`) and standard JSON-RPC 2.0 codes (`-32600` to `-32603`, plus implementation-defined `-32000` to `-32099`). It does **not** define a separate JSON-RPC code for authorization errors. Matching both the spec and Kvitbit's existing `readResourceMethod` (`apps/server/src/mcp/transport.ts:318-345`):

| Failure condition | Transport HTTP status | JSON-RPC `error.code` | Notes |
|---|---|---|---|
| Missing/invalid/revoked Bearer token | `401` | N/A (HTTP OAuth error + `WWW-Authenticate`) | Enforced before JSON-RPC dispatch (existing rule A1). |
| Missing `MCP-Session-Id` header | `400` | `-32600` or `-32000` | Session required for subscriptions. |
| Unknown/expired/cross-grant `MCP-Session-Id` | `404` | `-32001` or `-32000` | Triggers client re-initialization. |
| Missing/empty/non-string `params.uri`, invalid URI syntax, unsupported scheme, invalid ID format, or unknown URI template | `200` | **`-32602`** (`Invalid params`) | Matches existing `readResourceMethod` (`ResourceInvalidParams`). |
| Unsupported / non-subscribable resource URI (e.g., static immutable `kvitbit://guide` or binary blobs if excluded from subscriptions) | `200` | **`-32602`** (`Invalid params`) | Explicit message naming the unsupported resource URI. |
| Resource does not exist (or belongs to another workspace) | `200` | **`-32002`** (`Resource not found`) | Include `data: { uri, ... }` per MCP `resources.mdx` Error Handling example. |
| Valid OAuth token lacking scope/role for that resource (e.g., missing `documents:read`) | `200` (consistent with `readResourceMethod`) **or** `403` (`WWW-Authenticate: Bearer error="insufficient_scope", scope="..."`, SEP-835) | **`-32002`** with encoded `Forbidden` in `data` (matching `transport.ts:334-342`), or `-32000` | Keep consistent with `resources/read` in `transport.ts` so clients handle read and subscribe authorization uniformly; re-check authorization before emitting updates too, and drop notifications if the grant/role loses read access. |
| Per-session subscription cap exceeded (DoS guard, e.g., max 100 URIs/session) | `200` | **`-32000`** (Server error) | Prevents unbounded DB/memory growth per session. |
| Subscriptions disabled on server | `200` | **`-32601`** (`Method not found`) | Standard JSON-RPC when `subscribe: false`. |
| Unexpected internal defect | `500` | **`-32603`** (`Internal error`) | With `X-Request-Id` only (existing `transport.ts:397-401`). |

### 1.5 JSON-only `POST /mcp` + SSE `GET /mcp` and client `Accept` header subtleties

- **Confirmed spec-compliant:** In all three revisions (`2025-03-26`, `2025-06-18`, `2025-11-25`), `Sending Messages` §5 states that for a JSON-RPC request on `POST /mcp`, *"the server **MUST** either return `Content-Type: text/event-stream` ... or `Content-Type: application/json`, to return one JSON object. The client **MUST** support both these cases."* Meanwhile `Listening for Messages` §1–4 independently allows `GET /mcp` to return `Content-Type: text/event-stream` for server-initiated notifications unrelated to any POST request.
- **Confirmed SDK-compatible:** `@modelcontextprotocol/sdk`'s `WebStandardStreamableHTTPServerTransport` explicitly supports `enableJsonResponse: true` (JSON-only `POST`) alongside `GET /mcp` SSE (`handleGetRequest`), and its `StreamableHTTPClientTransport` handles `POST -> application/json` while concurrently listening on `GET -> text/event-stream`.
- **`Accept` header subtleties across Claude, Cursor, Codex, MCP SDKs, and custom clients:**
  - The spec says clients **MUST** send `Accept: application/json, text/event-stream` on `POST` and `Accept: text/event-stream` on `GET`.
  - **Interoperability trap on `POST /mcp`:** The official TS and Python MCP server SDKs strictly reject `POST` with **`406 Not Acceptable`** unless `Accept` contains *both* `application/json` and `text/event-stream`. In practice, curl tests, simple HTTP wrappers, and some older/custom MCP client builds send `Accept: application/json`, `Accept: */*`, or omit `Accept` on `POST` — and break on strict servers.
  - **Recommended Kvitbit `Accept` rules:**
    - **`POST /mcp`** (always returns `application/json` or empty `202`): Accept if `Accept` is absent, `*/*`, `application/*`, or includes `application/json` (regardless of whether `text/event-stream` is present). Return `406 Not Acceptable` only if an explicit `Accept` header rejects `application/json` (e.g., `Accept: text/html` or `application/json;q=0`). Parse comma-separated media ranges case-insensitively and strip `;q=...` parameters (RFC 9110 §12.5.1).
    - **`GET /mcp`** (always returns `text/event-stream`): Require `Accept` to match `text/event-stream` (not absent, not `application/json` alone, not `text/html`). Return `406 Not Acceptable` otherwise. (Wait: explicitly rejecting `*/*` on `GET /mcp` is also recommended so generic probes like `curl https://.../mcp` get `406` instead of hanging for 240 s; every compliant MCP client — Claude, Cursor, Codex, TS SDK, Python SDK — explicitly sends `Accept: text/event-stream` on `GET`.)
  - **Also check `Content-Type` on `POST /mcp`:** Require media type essence `application/json` (allowing `; charset=utf-8`), returning `415 Unsupported Media Type` otherwise.

---

## 2. Dual-Signature Webhook Secret Rotation

### 2.1 Current Kvitbit webhook signing baseline

From `docs/adr/0011-digests-quiet-hours-webhooks.md`, `packages/api-contract/src/webhooks.ts`, `packages/adapters/src/webhook/sign.ts`, and `packages/api-contract/src/docs/pages/webhooks.ts`:

- **Headers sent today:**
  - `X-Kvitbit-Event-Id`: event UUIDv7
  - `X-Kvitbit-Timestamp`: integer Unix seconds (fresh per delivery attempt / retry)
  - `X-Kvitbit-Signature`: `sha256=<64-lowercase-hex>`
- **Signed message:** `` `${timestamp}.${rawBody}` ``
- **Secret format:** 32 random bytes encoded as unpadded base64url (43 ASCII chars), used directly as UTF-8 key bytes (not base64-decoded).
- **Retry window:** `WEBHOOK_RETRY.windowSeconds = 86_400` (24 hours; exponential backoff 30 s -> 3600 s cap).
- **Published receiver sample (`verifyKvitbitWebhook` in `packages/api-contract/src/docs/pages/webhooks.ts:297-308`, parity-tested in `packages/adapters/test/webhook/sign.parity.test.ts`):**
  ```js
  const TOLERANCE_SECONDS = 300;

  export function verifyKvitbitWebhook(rawBody, headers, secret) {
    const timestamp = headers["x-kvitbit-timestamp"];
    const signature = headers["x-kvitbit-signature"];
    if (typeof timestamp !== "string" || typeof signature !== "string") return false;
    const age = Math.abs(Date.now() / 1000 - Number(timestamp));
    if (!(age <= TOLERANCE_SECONDS)) return false;
    const expected =
      "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  ```

### 2.2 Header format comparison and backward compatibility

| Approach | Wire format during rotation | Non-rotating format | Compatibility with existing `verifyKvitbitWebhook` | Industry precedent | Assessment for Kvitbit |
|---|---|---|---|---|---|
| **Comma-separated `X-Kvitbit-Signature`** *(Recommended)* | `X-Kvitbit-Signature: sha256=<new>, sha256=<old>` | `sha256=<current>` (unchanged) | **100% identical outside rotation** and on immediate (`0 s`) rotation; **breaks un-updated exact-match verifiers during a dual-sig grace window** (144 bytes vs 71 bytes) | **Stripe** (`Stripe-Signature: t=...,v1=<new>,v1=<old>`); **RFC 9110 §5.3** HTTP list syntax | **Best fit.** Kvitbit tokens (`sha256=<hex>`) contain no commas or spaces; survives HTTP proxy header folding (`val1, val2`); receiver stores only 1 secret (`KVITBIT_WEBHOOK_SECRET`). |
| **Space-separated `X-Kvitbit-Signature`** | `X-Kvitbit-Signature: sha256=<new> sha256=<old>` | `sha256=<current>` (unchanged) | Same breakage profile as comma-separated during grace window | **Standard Webhooks / Svix** (`webhook-signature: v1,<b64> v1,<b64>`) | **Inferior to comma here.** Standard Webhooks uses space only because each token already has an inner comma (`v1,<b64>`). HTTP intermediaries join repeated headers with `, `, not space. |
| **Separate / versioned headers** (e.g., `X-Kvitbit-Signature` + `X-Kvitbit-Signature-Previous`) | Primary header + second header | Primary header only | **Still does NOT give zero-downtime to un-updated verifiers:** if primary=`<new>`, old secret breaks immediately on rotate; if primary=`<old>`, new secret breaks when receiver swaps env var before grace expires | Custom / uncommon | **Worse UX & complexity.** Extra header in contract/OpenAPI, receiver must check two headers, no real compatibility win over comma-separated. |
| **Single signature + receiver-side dual secrets** | `X-Kvitbit-Signature: sha256=<new>` | `sha256=<current>` | Unchanged wire format, but requires 2 deployments on receiver per rotation | **GitHub** (`X-Hub-Signature-256`) | **Pushes operational burden onto every customer** (manage `PRIMARY` + `SECONDARY` secrets and deploy twice). |

**Key backward-compatibility takeaway:** No single-signature header scheme allows an un-updated exact-string verifier to swap secrets with zero downtime. With comma-separated `X-Kvitbit-Signature: sha256=<new>, sha256=<old>`:

1. Existing receivers that never rotate (or that choose immediate `0 s` rotation) see zero wire change.
2. Once a receiver updates `verifyKvitbitWebhook` once to split `x-kvitbit-signature` on `,`, every future rotation is zero-downtime while configuring only a **single** `KVITBIT_WEBHOOK_SECRET` env var.
3. Kvitbit's rotation UI and `/docs/webhooks` should explicitly warn: *"Before using a grace window, make sure your endpoint splits `X-Kvitbit-Signature` on `,` and accepts any matching `sha256=` signature. If your verifier only checks one signature, choose 'Expire previous secret immediately'."*

*(Note: Full Standard Webhooks headers `webhook-id`, `webhook-timestamp`, `webhook-signature` use a different signed payload `msg_id.timestamp.payload`, `whsec_` base64-decoded keys, and base64 digests. Adopting Standard Webhooks would be a separate parallel-header migration, not a rotation mechanism for `X-Kvitbit-Signature`.)*

### 2.3 Grace window, immediate rotation, and `expire-previous` lifecycle

- **Default grace window: 24 hours (`86_400` seconds).**
  - Matches Svix's 24-hour rotation overlap, Stripe's common 24-hour roll delay (Stripe allows immediate expiration or a delay up to 7 days), and Kvitbit's own `WEBHOOK_RETRY.windowSeconds = 86_400` (ensuring every in-flight event retrying across the 24h retry window can still verify cleanly).
- **Grace window options on rotate:**
  - Default `86_400` s (24 hours).
  - Allow `0` s (immediate expiration — required for **suspected secret compromise**, and acts as an escape hatch for legacy single-signature verifiers).
  - Optionally allow preset/bounded values up to `604_800` s (7 days, matching Stripe's cap) for slower deployment pipelines.
- **Explicit `expire-previous` action:**
  - Dedicated management operation (owner/admin session only, audited via `AuditEntry` without secrets) that clears `previous_secret_ciphertext` and `previous_secret_expires_at` immediately once the receiver has rolled out the new secret and confirmed deliveries pass.
  - Idempotent (no-op if no previous secret is active, or returns updated webhook view).
- **Maximum active secrets = 2 (re-rotation during an active grace window):**
  - Store `previous_secret_ciphertext` (nullable, AES-256-GCM under `KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY`) and `previous_secret_expires_at` (nullable `timestamptz`) on `workspace_webhooks` (excluded from `EXPORT_TABLES`).
  - If an admin rotates *again* while a previous secret is still active, overwrite `previous_secret_*` with the outgoing current secret (capped at 2 active secrets — never accumulate unbounded headers; UI warns that the oldest secret expires immediately).
- **Interaction with retries and `webhook.test`:**
  - Because Kvitbit re-signs every retry with a fresh `X-Kvitbit-Timestamp`, signing should resolve active secrets at **send time** (`[current]` if `previous` is null or `now >= previous_secret_expires_at`, else `[current, previous]`). Thus, expiring the previous secret takes effect immediately on the very next attempt or retry.
  - Ordering in the header: put the **new (current)** secret first (`sha256=<new>, sha256=<old>`).
  - `webhook.test` should use the same dual-signing helper so admins can verify their endpoint accepts the new secret (and dual header) before calling `expire-previous`.

### 2.4 Timestamp replay window and dual-signature verification algorithm

- **Timestamp replay window:** Keep **±300 seconds (5 minutes)** (`TOLERANCE_SECONDS = 300`).
  - Matches both Standard Webhooks (`WEBHOOK_TOLERANCE_IN_SECONDS = 5 * 60`, rejecting timestamps both too old and >5 min in the future) and Stripe (`DEFAULT_TOLERANCE = 300`; Stripe docs explicitly warn against setting tolerance to `0`).
  - **Hardening fix for `verifyKvitbitWebhook`:** Current sample uses `Number(timestamp)`, which accepts floats (`"1700000000.5"`) or padded strings (`" 1700000000 "`). Enforce `/^\d+$/` before parsing so only strict integer Unix seconds pass.
  - Remind receivers to keep event-id deduplication (`X-Kvitbit-Event-Id`) for at least `2 × TOLERANCE_SECONDS` (and ideally >= 24 hours to cover Kvitbit's retry window).

- **Dual-signature verification algorithm:**
  1. Read raw body bytes/UTF-8 string before JSON parsing.
  2. Validate `x-kvitbit-timestamp` matches `/^\d+$/` and `x-kvitbit-signature` is a non-empty string.
  3. Reject if `Math.abs(Date.now() / 1000 - Number(timestamp)) > 300`.
  4. Compute `expected` **once** (`"sha256=" + hmacSha256Hex(secret, `${timestamp}.${rawBody}`)` -> 71 ASCII bytes).
  5. Split `signatureHeader` on `,`, trim each entry, discard empty entries, and cap count (e.g., reject headers with `> 8` entries to prevent CPU DoS).
  6. Compare every candidate of length `expected.length` against `expected` using `timingSafeEqual`, accumulating a boolean without short-circuiting so neither digest bytes nor matching-position index leaks via timing.

- **Updated `verifyKvitbitWebhook` sample (drop-in replacement for `packages/api-contract/src/docs/pages/webhooks.ts` and `packages/adapters/test/webhook/sign.parity.test.ts`):**
  ```js
  import { createHmac, timingSafeEqual } from "node:crypto";

  const TOLERANCE_SECONDS = 300;
  const MAX_SIGNATURES = 8;

  // rawBody: the request body exactly as received, as a string. Parse JSON only after this passes.
  export function verifyKvitbitWebhook(rawBody, headers, secret) {
    const timestamp = headers["x-kvitbit-timestamp"];
    const signatureHeader = headers["x-kvitbit-signature"];
    if (typeof timestamp !== "string" || !/^\d+$/.test(timestamp)) return false;
    if (typeof signatureHeader !== "string" || signatureHeader.length === 0) return false;

    const age = Math.abs(Date.now() / 1000 - Number(timestamp));
    if (!(age <= TOLERANCE_SECONDS)) return false;

    const candidates = signatureHeader
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (candidates.length === 0 || candidates.length > MAX_SIGNATURES) return false;

    const expected = Buffer.from(
      "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex"),
      "utf8",
    );

    let matched = false;
    for (const candidate of candidates) {
      const actual = Buffer.from(candidate, "utf8");
      if (actual.length === expected.length && timingSafeEqual(actual, expected)) {
        matched = true;
      }
    }
    return matched;
  }
  ```

---

## 3. Engineering Checklist & Gotchas for Implementation

1. **Gate SSE priming events on `protocolVersion >= "2025-11-25"`:** Sending `id: ...\ndata: \n\n` to `2025-03-26` or `2025-06-18` clients breaks older SDK parsers that call `JSON.parse("")`.
2. **Store MCP sessions, subscriptions, and SSE replay events in shared Postgres (not process memory):** Cloud Run can route `initialize`, `resources/subscribe`, `GET /mcp`, and `Last-Event-ID` reconnects to different container instances.
3. **Bind `MCP-Session-Id` to `(grantId, userId, workspaceId)` and authenticate every request:** Never treat session ID as auth; return `404` on cross-grant mismatch to avoid existence oracles. Re-verify read permission before emitting `notifications/resources/updated`.
4. **Close `GET /mcp` cleanly at ~240 s (with small jitter) + `retry:` field + `: keepalive\n\n` every ~25 s:** Stays well under Cloud Run's 300 s default request timeout and leverages `2025-11-25` polling resumption seamlessly.
5. **Be liberal on `POST /mcp` `Accept`, strict on `GET /mcp` `Accept`:** Accept `application/json`, `*/*`, or omitted `Accept` on `POST /mcp` (avoiding 406 breakage for curl/simple clients); require `text/event-stream` on `GET /mcp` and return `406` (not `405`) when absent.
6. **Keep stateless `POST /mcp` working when `MCP-Session-Id` is omitted:** Only require `MCP-Session-Id` (`400` if missing, `404` if invalid/expired) on `GET /mcp`, `DELETE /mcp`, `resources/subscribe`, and `resources/unsubscribe`.
7. **Handle aged-out `Last-Event-ID` gracefully:** If a valid session's cursor fell off the replay window, emit `notifications/resources/updated` for currently subscribed URIs instead of returning a permanent `400`.
8. **Webhook rotation compatibility:** Comma-separated `X-Kvitbit-Signature: sha256=<new>, sha256=<old>` is zero-change outside rotation, but un-updated receivers running v1 `verifyKvitbitWebhook` will fail during a grace window. Ship `gracePeriodSeconds = 86_400` default + `0` (immediate) option + `expire-previous` action, update the documented `verifyKvitbitWebhook` sample, and expand `packages/adapters/test/webhook/sign.parity.test.ts` to cover single, dual (matching first or second), malformed, and expired-previous cases.

---

## 4. Primary Sources

- MCP Specification `2025-11-25` — Transports: https://modelcontextprotocol.io/specification/2025-11-25/basic/transports
- MCP Specification `2025-06-18` — Transports: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
- MCP Specification `2025-03-26` — Transports: https://modelcontextprotocol.io/specification/2025-03-26/basic/transports
- MCP Specification `2025-11-25` — Server Resources: https://modelcontextprotocol.io/specification/2025-11-25/server/resources
- MCP Specification `2025-11-25` — Security Best Practices (Session Hijacking): https://modelcontextprotocol.io/specification/2025-11-25/basic/security_best_practices
- MCP Specification `2025-11-25` — Key Changes (SEP-1699, Issue #1847, PR #1439, SEP-1319): https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/changelog.mdx
- MCP TypeScript Schemas (`2025-11-25`, `2025-06-18`, `2025-03-26`): https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/schema/2025-11-25/schema.ts
- Official MCP TypeScript SDK (`v1.x`) Streamable HTTP transports:
  - Server: https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/src/server/webStandardStreamableHttp.ts
  - Client: https://github.com/modelcontextprotocol/typescript-sdk/blob/v1.x/src/client/streamableHttp.ts
- WHATWG HTML Standard — Server-Sent Events (§9.2): https://html.spec.whatwg.org/multipage/server-sent-events.html
- RFC 9110 — HTTP Semantics (§5.1, §5.3, §9.3.5, §12.5.1, §15.5.7): https://httpwg.org/specs/rfc9110.html
- Google Cloud Run — Request timeout configuration: https://cloud.google.com/run/docs/configuring/request-timeout
- Standard Webhooks Specification v1.0.0 & JS library:
  - https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
  - https://github.com/standard-webhooks/standard-webhooks/blob/main/libraries/javascript/src/index.ts
- Stripe Webhooks — Signature verification, secret rolling, and `stripe-node` verifier:
  - https://docs.stripe.com/webhooks/signature
  - https://docs.stripe.com/webhooks
  - https://github.com/stripe/stripe-node/blob/master/src/Webhooks.ts
- Svix — Verifying payloads & secret rotation: https://docs.svix.com/receiving/verifying-payloads/how-manual
- GitHub — Validating webhook deliveries: https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
- Kvitbit codebase references:
  - `apps/server/src/mcp/transport.ts`, `apps/server/src/mcp/routes.ts`, `apps/server/src/mcp/resources.ts`
  - `docs/design/http-mcp-contracts.md` (§6)
  - `docs/adr/0011-digests-quiet-hours-webhooks.md`
  - `packages/api-contract/src/webhooks.ts`, `packages/api-contract/src/docs/pages/webhooks.ts`
  - `packages/adapters/src/webhook/sign.ts`, `packages/adapters/test/webhook/sign.parity.test.ts`
