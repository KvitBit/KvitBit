/** In-process API routing shared by generated MCP tools and transfer-link redemption. */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { provideInternalApiCaller } from "../http/edge/internalCaller";
import type { AuthenticatedMcpCaller } from "./caller";

export class HttpToolFailure extends Schema.TaggedError<
  HttpToolFailure,
  { readonly brand: unique symbol }
>()("HttpToolFailure", { status: Schema.Finite, body: Schema.Json }) {}

export class HttpToolRouter extends Context.Service<
  HttpToolRouter,
  Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    HttpToolFailure,
    HttpServerRequest.HttpServerRequest | Scope.Scope
  >
>()("@kvitbit/server/mcp/internalRoute/HttpToolRouter") {}

export const responseError = () =>
  HttpToolFailure.make({ status: 500, body: { message: "Invalid API response" } });

/** Runs one API operation in process as the MCP grant's principal and returns its response. */
export const routeInternal = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  operationId: string,
  principal: AuthenticatedMcpCaller["principal"],
) {
  const router = yield* HttpToolRouter;
  const captured = yield* Ref.make<HttpServerResponse.HttpServerResponse | undefined>(undefined);
  yield* HttpEffect.toHandled(router, (_request, innerResponse) =>
    Ref.set(captured, innerResponse),
  ).pipe(
    Effect.provideService(HttpServerRequest.HttpServerRequest, request),
    provideInternalApiCaller({ operationId, principal }),
  );
  const response = yield* Ref.get(captured);
  if (response === undefined) return yield* responseError();
  return response;
});
