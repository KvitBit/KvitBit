/**
 * What a typed-client response said beyond its decoded body (ui-port-contracts 2.3). Pure
 * context: the transport (`./transport`) fills the cell, callers only read it.
 */

import * as Context from "effect/Context";

/** What the last response of a call said, beyond its decoded body (ui-port-contracts 2.3). */
export interface ObservedResponse {
  readonly status: number;
  readonly requestId: string | null;
  /** Parsed from a strong `ETag: "<revision>"`. */
  readonly etag: number | null;
  /**
   * The raw `ETag` header (collection tags are opaque, http-mcp-contracts 3.2): compare it for
   * equality and send it back in `If-None-Match`, never in `If-Match`.
   */
  readonly tag: string | null;
  /** `Idempotent-Replayed: true`: the server returned the stored result of this key. */
  readonly replayed: boolean;
}

/**
 * Cell `attempt` provides per command: the response of the latest endpoint call that succeeded
 * (decoded, or returned raw in `response-only` mode), for success metadata. Failures never read
 * it; a decode failure is annotated with its own response (`annotateFailedResponse`), so sibling
 * calls cannot misattribute one.
 */
export interface ResponseCell {
  current: ObservedResponse | null;
}

export class ResponseObserver extends Context.Service<ResponseObserver, ResponseCell>()(
  "@kvitbit/ui-port/api/observer/ResponseObserver",
) {}

export const emptyResponseCell = (): ResponseCell => ({ current: null });
