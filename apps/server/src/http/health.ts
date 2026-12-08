/**
 * Operational probes (board agreement #871/#878/#913, http-mcp-contracts section 1):
 * - `GET /healthz` and `GET /livez`: liveness (200 `{ status: "ok" }` whenever the process can answer,
 *   without touching Postgres). External probes routed to `*.a.run.app` use `/livez` because Google
 *   Front End intercepts `/healthz` on the default Cloud Run host with 404.
 * - `GET /readyz`: readiness (`SELECT 1` within 1s -> 200 `{ status: "ok" }`, else 503).
 */
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as SqlClient from "effect/sql/SqlClient";

const READY_TIMEOUT = Duration.seconds(1);

const livenessResponse = Effect.succeed(
  HttpServerResponse.jsonUnsafe(
    { status: "ok" },
    { status: 200, headers: { "cache-control": "no-store" } },
  ),
);

export const HealthRoutesLive = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const sql = yield* SqlClient.SqlClient;

    yield* router.add("GET", "/healthz", livenessResponse);
    yield* router.add("GET", "/livez", livenessResponse);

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
        Effect.catchCause(() =>
          Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              { status: "unavailable" },
              { status: 503, headers: { "cache-control": "no-store" } },
            ),
          ),
        ),
      ),
    );
  }),
);
