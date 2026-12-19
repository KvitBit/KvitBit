import type { Principal } from "@kvitbit/api-contract";
import type { MemberCaller, RequestOptions } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";

export class HttpToolFailure extends Schema.TaggedError<
  HttpToolFailure,
  { readonly brand: unique symbol }
>()("HttpToolFailure", { status: Schema.Finite, body: Schema.Json }) {}

export interface OperationCallInput {
  readonly caller: MemberCaller;
  readonly principal: Principal;
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, Schema.Json>>;
  readonly payload?: Schema.Json | undefined;
  readonly expectedRevision?: number | undefined;
  readonly requestOptions?: RequestOptions<never> | undefined;
}

export interface DownloadCallInput {
  readonly caller: MemberCaller;
  readonly principal: Principal;
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, Schema.Json>>;
  readonly payload?: Schema.Json | undefined;
}

export interface UploadCallInput {
  readonly caller: MemberCaller;
  readonly principal: Principal;
  readonly params: Readonly<Record<string, string>>;
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly maxBytes: number;
}

export interface CoreOperationsService {
  readonly invoke: (
    operationId: string,
    input: OperationCallInput,
  ) => Effect.Effect<Schema.Json, HttpToolFailure>;
  readonly download: (
    operationId: string,
    input: DownloadCallInput,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpToolFailure>;
  readonly upload: (
    operationId: string,
    input: UploadCallInput,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, HttpToolFailure>;
  readonly hasOperation: (operationId: string) => boolean;
}

export class CoreOperations extends Context.Service<CoreOperations, CoreOperationsService>()(
  "@kvitbit/server/operations/types/CoreOperations",
) {}
