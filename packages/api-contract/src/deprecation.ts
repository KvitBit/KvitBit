import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const withZeroMillis = Str.replace(/(?:\.000)?Z$/, ".000Z");

const UtcSecond = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.000)?Z$/),
  // DateTime.make can roll an impossible calendar date into the next month.
  Schema.makeFilter(
    (value) =>
      Option.exists(
        DateTime.make(value),
        (date) => DateTime.formatIso(date) === withZeroMillis(value),
      ),
    { expected: "a valid UTC calendar date and time" },
  ),
).pipe(Schema.decodeTo(Schema.DateTimeUtcFromString));

// HTTP-date uses the Internet Message Format year semantics (RFC 9110 §5.6.7).
const SunsetDate = UtcSecond.check(
  Schema.makeFilter((date) => DateTime.toDateUtc(date).getUTCFullYear() >= 1900, {
    expected: "an HTTP date in 1900 or later",
  }),
);

const NoticeUrl = Schema.URLFromString.check(
  Schema.makeFilter((url) => url.protocol === "https:" || url.protocol === "http:", {
    expected: "an HTTP or HTTPS migration notice URL",
  }),
);

const Schedule = Schema.Struct({
  deprecatedAt: UtcSecond,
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
