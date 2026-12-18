/**
 * MCP Streamable HTTP session lifecycle helpers (ADR-0016).
 *
 * - Session IDs are CSPRNG visible-ASCII tokens (`mcps_<32-byte-base64url>`).
 * - Every session is bound to `(workspaceId, userId, grantId)` — the header never authenticates.
 * - Idle TTL is 24 hours; `MCP_MAX_SUBSCRIPTIONS_PER_SESSION` caps per-session URIs at 100.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import {
  type McpSessionOwner,
  type McpSessionRecord,
  McpSessionsRepo,
} from "../persistence/repos/mcpSessions";
import type { AuthenticatedMcpCaller } from "./caller";

export { MCP_MAX_SUBSCRIPTIONS_PER_SESSION, MCP_SESSION_HEADER } from "@kvitbit/api-contract";
export const MCP_SESSION_TTL_MILLIS = 24 * 60 * 60 * 1000;
export const MCP_SSE_RETRY_MS = 2_000;

const VISIBLE_ASCII_SESSION_ID = /^[\x21-\x7E]{1,256}$/;
const NON_NEGATIVE_INT = /^\d+$/;

export const isValidSessionIdFormat = (value: string): boolean =>
  VISIBLE_ASCII_SESSION_ID.test(value);

/** Generates a 256-bit CSPRNG visible-ASCII `MCP-Session-Id` (`mcps_<base64url>`). */
export const generateSessionId = (): string => {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `mcps_${Buffer.from(bytes).toString("base64url")}`;
};

export const sessionOwnerOf = (auth: AuthenticatedMcpCaller): McpSessionOwner => ({
  workspaceId: auth.grant.workspaceId,
  userId: auth.principal.userId,
  grantId: auth.grant.grantId,
});

export const sessionTimestamps = Effect.map(DateTime.now, (instant) => ({
  now: DateTime.formatIso(instant),
  expiresAt: instant.pipe(DateTime.addDuration(MCP_SESSION_TTL_MILLIS), DateTime.formatIso),
}));

/** Version gate for `2025-11-25` empty-data SSE priming events (breaks `2025-03-26`/`2025-06-18`). */
export const supportsSsePriming = (protocolVersion: string): boolean =>
  protocolVersion >= "2025-11-25";

/** Parses `Last-Event-ID` into a non-negative integer sequence cursor. */
export const parseLastEventId = (
  header: string | undefined,
): { readonly valid: boolean; readonly seq: number | null } => {
  if (header === undefined) return { valid: true, seq: null };
  const trimmed = Str.trim(header);
  if (trimmed === "") return { valid: true, seq: null };
  if (!NON_NEGATIVE_INT.test(trimmed)) return { valid: false, seq: null };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return { valid: false, seq: null };
  return { valid: true, seq: parsed };
};

export const mintSession = Effect.fn("mcp.mintSession")(function* (
  auth: AuthenticatedMcpCaller,
  protocolVersion: string,
): Effect.fn.Return<McpSessionRecord, never, McpSessionsRepo> {
  const repo = yield* McpSessionsRepo;
  const { now, expiresAt } = yield* sessionTimestamps;
  const owner = sessionOwnerOf(auth);
  return yield* repo
    .create({
      id: generateSessionId(),
      ...owner,
      protocolVersion,
      now,
      expiresAt,
    })
    .pipe(Effect.orDie);
});

export const loadActiveSession = Effect.fn("mcp.loadActiveSession")(function* (
  sessionId: string,
  auth: AuthenticatedMcpCaller,
) {
  if (!isValidSessionIdFormat(sessionId)) return Option.none<McpSessionRecord>();
  const repo = yield* McpSessionsRepo;
  const { now, expiresAt } = yield* sessionTimestamps;
  const owner = sessionOwnerOf(auth);
  const found = yield* repo.findActive(sessionId, owner, now);
  if (Option.isSome(found)) {
    yield* repo.touch(owner.workspaceId, sessionId, now, expiresAt);
  }
  return found;
});

export const terminateSession = Effect.fn("mcp.terminateSession")(function* (
  sessionId: string,
  auth: AuthenticatedMcpCaller,
) {
  if (!isValidSessionIdFormat(sessionId)) return false;
  const repo = yield* McpSessionsRepo;
  const { now } = yield* sessionTimestamps;
  return yield* repo.close(sessionId, sessionOwnerOf(auth), now);
});
