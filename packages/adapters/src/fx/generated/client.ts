// Generated from packages/adapters/openapi/cnb.swagger.json by bun run generate:cnb. Do not edit.
// @effect-diagnostics preferNamespaceImport:off missedPipeableOpportunity:off

import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Schema from "effect/Schema";

export type ExRateDailyRest = {
  readonly amount?: number;
  readonly country?: string;
  readonly currency?: string;
  readonly currencyCode?: string;
  readonly order?: number;
  readonly rate?: number;
  readonly validFor?: string;
};

export const ExRateDailyRest = Schema.Struct({
  amount: Schema.optionalKey(
    Schema.Number.annotate({ format: "int64" }).check(
      Schema.isInt().annotate({ expected: "an integer" }),
    ),
  ),
  country: Schema.optionalKey(Schema.String),
  currency: Schema.optionalKey(Schema.String),
  currencyCode: Schema.optionalKey(Schema.String),
  order: Schema.optionalKey(
    Schema.Number.annotate({ format: "int32" }).check(
      Schema.isInt().annotate({ expected: "an integer" }),
    ),
  ),
  rate: Schema.optionalKey(Schema.Finite),
  validFor: Schema.optionalKey(Schema.String.annotate({ format: "date" })),
}).annotate({ title: "ExRateDailyRest", identifier: "ExRateDailyRest" });

export type ExRateDailyResponse = { readonly rates?: globalThis.ReadonlyArray<ExRateDailyRest> };

export const ExRateDailyResponse = Schema.Struct({
  rates: Schema.optionalKey(Schema.Array(ExRateDailyRest)),
}).annotate({ title: "ExRateDailyResponse", identifier: "ExRateDailyResponse" });

export type ErrorResponse = {
  readonly description?: string;
  readonly endPoint?: string;
  readonly errorCode?: "INTERNAL_SERVER_ERROR" | "VALIDATION_ERROR";
  readonly happenedAt?: string;
  readonly messageId?: string;
};

export const ErrorResponse = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  endPoint: Schema.optionalKey(Schema.String),
  errorCode: Schema.optionalKey(Schema.Literals(["INTERNAL_SERVER_ERROR", "VALIDATION_ERROR"])),
  happenedAt: Schema.optionalKey(Schema.String.annotate({ format: "date-time" })),
  messageId: Schema.optionalKey(Schema.String),
}).annotate({ title: "ErrorResponse", identifier: "ErrorResponse" });

export type DailyUsingGET1Query = { readonly date?: string; readonly lang?: "CZ" | "EN" };

export const DailyUsingGET1Query = Schema.Struct({
  date: Schema.optionalKey(Schema.String.annotate({ format: "date" })),
  lang: Schema.optionalKey(Schema.Literals(["CZ", "EN"])),
});

export type DailyUsingGET1200 = ExRateDailyResponse;

export const DailyUsingGET1200 = ExRateDailyResponse;

export type DailyUsingGET1400 = ErrorResponse;

export const DailyUsingGET1400 = ErrorResponse;

export type DailyUsingGET1500 = ErrorResponse;

export const DailyUsingGET1500 = ErrorResponse;

class ExratesGroup extends HttpApiGroup.make("/exrates")
  .add(
    HttpApiEndpoint.get("dailyUsingGET1", "/cnbapi/exrates/daily", {
      query: DailyUsingGET1Query,
      success: DailyUsingGET1200,
      error: [
        DailyUsingGET1400.pipe(HttpApiSchema.status(400)),
        HttpApiSchema.Empty(404).annotate({ description: "Not Found" }),
        DailyUsingGET1500,
      ],
    })
      .annotate(OpenApi.Identifier, "dailyUsingGET_1")
      .annotate(OpenApi.Summary, "Returns last valid data for selected day"),
  )
  .annotate(OpenApi.Description, "Central bank exchange rate fixing") {}

export class CnbApi extends HttpApi.make("CnbApi")
  .annotate(OpenApi.Title, "cnb-api")
  .annotate(OpenApi.Version, "1.0")
  .annotate(OpenApi.Servers, [{ url: "https://api.cnb.cz" }])
  .add(ExratesGroup) {}

export const make = HttpApiClient.make(CnbApi, { baseUrl: "https://api.cnb.cz" });
