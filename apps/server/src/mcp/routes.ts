/**
 * `McpRoutesLive` on `effect/http` `HttpRouter`:
 * - `GET /.well-known/oauth-protected-resource`
 * - `GET /.well-known/oauth-protected-resource/mcp`
 * - `POST /mcp` (Streamable HTTP JSON-RPC 2.0, stateless + `MCP-Session-Id`)
 * - `GET /mcp` (Streamable HTTP SSE with `Last-Event-ID` resumability, ADR-0016)
 * - `DELETE /mcp` (Session termination, 204 No Content, ADR-0016)
 * - `GET /mcp/downloads/pdf` and `GET|POST|PUT /mcp/transfers` (signed links, section 6.10)
 */
import {
  MCP_PATH,
  MCP_PDF_DOWNLOAD_PATH,
  MCP_TRANSFER_PATH,
  OAUTH_PROTECTED_RESOURCE_METADATA_PATH,
} from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import type * as SqlClient from "effect/sql/SqlClient";
import { TrustedTracingDisabledLive, withRequestLogging } from "../http/edge/requestId";
import { emitPreAdmissionOutcome } from "../logging/diagnostics";
import { freshRequestId, RequestLogContext } from "../logging/trace";
import { protectedResourceMetadata } from "./caller";
import { McpConfig } from "./config";
import { McpConfirmationsLive } from "./confirmation";
import { HttpToolRouter, responseError } from "./httpDispatch";
import { handlePdfDownload } from "./pdfDownload";
import { handleTransfer } from "./transfer";
import {
  handleMcpDelete,
  handleMcpGet,
  handleMcpPost,
  type McpTransportServices,
} from "./transport";

const methodNotAllowed = HttpServerResponse.jsonUnsafe(
  {
    jsonrpc: "2.0",
    error: { code: -32000, message: "Method Not Allowed: use GET, POST, or DELETE /mcp" },
    id: null,
  },
  {
    status: 405,
    headers: { allow: "GET, POST, DELETE", "cache-control": "no-store" },
  },
);

const handleMethodNotAllowed = withRequestLogging(
  Effect.gen(function* () {
    const logContext = yield* RequestLogContext;
    const requestId = logContext?.requestId ?? freshRequestId();
    if (logContext !== undefined) {
      logContext.channel = "mcp";
      logContext.route = MCP_PATH;
    }
    yield* Effect.annotateCurrentSpan("http.request.id", requestId);
    yield* Effect.annotateCurrentSpan("http.route", MCP_PATH);
    yield* Effect.annotateCurrentSpan("http.response.status_code", 405);
    yield* emitPreAdmissionOutcome({
      status: 405,
      failureClass: "method_not_allowed",
      reason: "method_not_allowed",
      commitCertainty: "none",
      recommendedAction: "correct",
      observationSource: "mcp_transport",
      channel: "mcp",
      route: MCP_PATH,
    });
    return HttpServerResponse.setHeader(methodNotAllowed, "x-request-id", requestId);
  }),
);

export const McpRoutesLive = Layer.merge(
  TrustedTracingDisabledLive,
  HttpRouter.use(
    Effect.fn("registerMcpRoutes")(function* (router: HttpRouter.HttpRouter) {
      const config = yield* McpConfig;
      const services = yield* Effect.context<
        Exclude<McpTransportServices, HttpToolRouter> | SqlClient.SqlClient
      >();
      const metadata = protectedResourceMetadata(config.appOrigin);
      const metadataResponse = Effect.succeed(
        HttpServerResponse.jsonUnsafe(metadata, {
          status: 200,
          headers: { "cache-control": "public, max-age=300" },
        }),
      );

      yield* router.add("GET", OAUTH_PROTECTED_RESOURCE_METADATA_PATH, metadataResponse);
      yield* router.add(
        "GET",
        `${OAUTH_PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}`,
        metadataResponse,
      );
      // The router erases individual endpoint error types. Normalize them at this boundary.
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off
      const apiDispatch = router.asHttpEffect().pipe(Effect.mapError(responseError));
      yield* router.add(
        "GET",
        MCP_PATH,
        Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
          handleMcpGet(request, config).pipe(
            Effect.provideService(HttpToolRouter, apiDispatch),
            Effect.provideContext(services),
          ),
        ),
      );
      yield* router.add(
        "DELETE",
        MCP_PATH,
        Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
          handleMcpDelete(request, config).pipe(
            Effect.provideService(HttpToolRouter, apiDispatch),
            Effect.provideContext(services),
          ),
        ),
      );
      yield* router.add(
        "POST",
        MCP_PATH,
        Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
          handleMcpPost(request, config).pipe(
            Effect.provideService(HttpToolRouter, apiDispatch),
            Effect.provideContext(services),
          ),
        ),
      );
      for (const method of ["PUT", "PATCH"] as const) {
        yield* router.add(method, MCP_PATH, handleMethodNotAllowed);
      }
      yield* router.add(
        "GET",
        MCP_PDF_DOWNLOAD_PATH,
        Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => {
          const token = new URL(request.url, config.appOrigin).searchParams.get("token") ?? "";
          return handlePdfDownload(config, token).pipe(Effect.provideContext(services));
        }),
      );
      const transfer = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
        handleTransfer(config, request).pipe(
          Effect.provideService(HttpToolRouter, apiDispatch),
          Effect.provideContext(services),
        ),
      );
      for (const method of ["GET", "POST", "PUT"] as const) {
        yield* router.add(method, MCP_TRANSFER_PATH, transfer);
      }
    }),
  ).pipe(Layer.provide(McpConfirmationsLive)),
);
