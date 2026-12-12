/** ČNB's JSON API and text feed use separate hosts. Keep both attempts bounded. */
import { CurrencyCode, IsoDate } from "@kvitbit/domain/contract";
import { type CnbFixing, ExchangeRates } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as CnbDailyTxt from "./CnbDailyTxt";
import { MalformedFeed } from "./parse";

const positiveInt = Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)));
const Daily = Schema.Struct({
  rates: Schema.NonEmptyArray(
    Schema.Struct({
      validFor: IsoDate,
      order: positiveInt,
      currencyCode: CurrencyCode,
      amount: positiveInt,
      rate: Schema.Finite.pipe(Schema.check(Schema.isGreaterThan(0))),
    }),
  ),
});

const parse = Effect.fn("CnbDaily.parse")(function* (date: IsoDate, { rates }: typeof Daily.Type) {
  const { validFor, order } = rates[0];
  if (
    validFor > date ||
    !Arr.every(rates, (row) => row.validFor === validFor && row.order === order) ||
    new Set(Arr.map(rates, (row) => row.currencyCode)).size !== rates.length
  ) {
    return yield* MalformedFeed.make({ message: "inconsistent CNB daily fixing" });
  }
  return {
    fixingDate: validFor,
    sequence: order,
    rates: Arr.map(rates, (row) => ({
      code: row.currencyCode,
      quantity: row.amount,
      rate: BigDecimal.fromNumberUnsafe(row.rate),
    })),
  } satisfies CnbFixing;
});

const timeout = "3 seconds";
const make = Effect.gen(function* () {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const text = yield* CnbDailyTxt.make({ timeout });
  return ExchangeRates.of({
    fixing: Effect.fn("CnbDaily.fixing")(function* (date) {
      return yield* client
        .get("https://api.cnb.cz/cnbapi/exrates/daily", { urlParams: { date } })
        .pipe(
          Effect.flatMap((response) => response.json),
          Effect.timeout(timeout),
          Effect.retry({ times: 1 }),
          Effect.flatMap(Schema.decodeUnknownEffect(Daily)),
          Effect.flatMap((body) => parse(date, body)),
          Effect.catch((error) =>
            Effect.logWarning("CNB JSON failed", { date, reason: error._tag }).pipe(
              Effect.andThen(text.fixing(date)),
            ),
          ),
        );
    }),
  });
});

export const layerFetch = Layer.effect(ExchangeRates, make).pipe(
  Layer.provide(FetchHttpClient.layer),
);
