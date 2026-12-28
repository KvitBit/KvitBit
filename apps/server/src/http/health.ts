/**
 * Operational probes (board agreement #871/#878/#913, http-mcp-contracts section 1):
 * - `GET /healthz` and `GET /ops/liveness`: liveness (200 `{ status: "ok" }` whenever the process can answer).
 * - `GET /readyz`: readiness (`SELECT 1` within 1s -> 200 `{ status: "ok" }`, else 503).
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as SqlClient from "effect/sql/SqlClient";
import { failureChain } from "../logging/failure";

export const HEALTHZ_PATH = "/healthz";

const READY_TIMEOUT = Duration.seconds(1);

export const HealthRoutesLive = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const sql = yield* SqlClient.SqlClient;

    const live = Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        { status: "ok" },
        { status: 200, headers: { "cache-control": "no-store" } },
      ),
    );
    yield* router.add("GET", HEALTHZ_PATH, live);
    yield* router.add("GET", "/ops/liveness", live);

    yield* router.add(
      "GET",
      "/readyz",
      sql`select 1 as ok`.pipe(
        Effect.timeout(READY_TIMEOUT),
        Effect.as(
          HttpServerResponse.jsonUnsafe(
            { status: "ok" },
            { status: 200, headers: { "cache-control": "no-store" } },
          ),
        ),
        // A TimeoutError means slow, a SqlError chain means failing.
        Effect.catchCause((cause) =>
          Effect.logWarning("Readiness check failed").pipe(
            Effect.annotateLogs({ event: "readiness_failed", failure: failureChain(cause) }),
            Effect.as(
              HttpServerResponse.jsonUnsafe(
                { status: "unavailable" },
                { status: 503, headers: { "cache-control": "no-store" } },
              ),
            ),
          ),
        ),
      ),
    );
  }),
);
