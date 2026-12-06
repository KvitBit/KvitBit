import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const SunsetDate = Schema.DateTimeUtcFromString.check(
  Schema.makeFilter(
    (date) => {
      const year = DateTime.toDateUtc(date).getUTCFullYear();
      return year >= 1000 && year <= 9999;
    },
    { expected: "a UTC instant with a four-digit year" },
  ),
);

const NoticeUrl = Schema.URLFromString.check(
  Schema.makeFilter((url) => url.protocol === "https:" || url.protocol === "http:", {
    expected: "an HTTP or HTTPS migration notice URL",
  }),
);

const Schedule = Schema.Struct({
  deprecatedAt: Schema.DateTimeUtcFromString,
  sunset: Schema.optionalKey(Schema.Struct({ at: SunsetDate, notice: NoticeUrl })),
}).check(
  Schema.makeFilter(
    ({ deprecatedAt, sunset }) =>
      sunset === undefined || DateTime.isLessThanOrEqualTo(deprecatedAt, sunset.at),
    { expected: "a sunset date on or after the deprecation date" },
  ),
);
const decodeSchedule = Schema.decodeUnknownResult(Schedule);

export class EndpointDeprecation extends Context.Service<
  EndpointDeprecation,
  typeof Schedule.Type
>()("@kvitbit/api-contract/deprecation/EndpointDeprecation") {}

/** Pass to an endpoint's annotateMerge. Invalid schedules fail when the contract is built. */
export const deprecateEndpoint = (schedule: typeof Schedule.Encoded) =>
  Context.make(EndpointDeprecation, Result.getOrThrow(decodeSchedule(schedule))).pipe(
    Context.add(OpenApi.Deprecated, true),
  );

export class DeprecationHeaders extends HttpApiMiddleware.Service<DeprecationHeaders>()(
  "kvitbit/edge/DeprecationHeaders",
) {}
