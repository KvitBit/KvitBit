import { DeprecationHeaders, EndpointDeprecation } from "@kvitbit/api-contract";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

export const addDeprecationHeaders =
  ({ deprecatedAt, sunset }: Context.Service.Shape<typeof EndpointDeprecation>) =>
  (response: HttpServerResponse.HttpServerResponse) => {
    const deprecated = HttpServerResponse.setHeader(
      response,
      "Deprecation",
      `@${Math.floor(DateTime.toEpochMillis(deprecatedAt) / 1000)}`,
    );
    if (sunset === undefined) return deprecated;

    return deprecated.pipe(
      HttpServerResponse.setHeader("Sunset", Headers.formatHttpDate(sunset.at)),
      HttpServerResponse.appendHeader("Link", `<${sunset.notice.href}>; rel="sunset"`),
    );
  };

export const DeprecationHeadersLive = Layer.succeed(
  DeprecationHeaders,
  DeprecationHeaders.of(
    Effect.fnUntraced(function* (handler, { endpoint }) {
      const schedule = Context.getOption(endpoint.annotations, EndpointDeprecation);
      if (Option.isSome(schedule)) {
        // HttpApiBuilder encodes typed errors after its middleware has run.
        yield* HttpEffect.appendPreResponseHandler((_request, response) =>
          Effect.succeed(response.pipe(addDeprecationHeaders(schedule.value))),
        );
      }
      return yield* handler;
    }),
  ),
);
