import type { Principal } from "@kvitbit/api-contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** A credential resolved by the MCP adapter for one specific in-process API operation. */
class InternalApiCaller extends Context.Service<
  InternalApiCaller,
  { readonly operationId: string; readonly principal: Principal }
>()("@kvitbit/server/http/edge/internalCaller/InternalApiCaller") {}

export const internalApiCaller = Effect.serviceOption(InternalApiCaller);
export const provideInternalApiCaller = Effect.provideService(InternalApiCaller);
