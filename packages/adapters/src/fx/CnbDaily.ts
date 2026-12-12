/** ČNB's JSON API and text feed use separate hosts. Keep both attempts bounded. */
import { CurrencyCode, IsoDate } from "@kvitbit/domain/contract";
import { type CnbFixing, ExchangeRates } from "@kvitbit/domain/ports";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as CnbDailyTxt from "./CnbDailyTxt";
import * as CnbClient from "./generated/client";
import { MalformedFeed } from "./parse";

// Swagger makes every field optional. A usable fixing needs a single publication
// and one positive quote per currency, with the bank's original quantity.
const malformed = MalformedFeed.make({ message: "incomplete or inconsistent CNB daily fixing" });
const isDate = Schema.is(IsoDate);
const isCurrency = Schema.is(CurrencyCode);
const positiveInt = Schema.is(Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0))));

const parse = Effect.fn("CnbDaily.parse")(function* (
  date: IsoDate,
  { rates }: CnbClient.ExRateDailyResponse,
) {
  const { validFor, order } = rates?.[0] ?? {};
  if (!isDate(validFor) || validFor > date || !positiveInt(order)) return yield* malformed;
  const seen = new Set<string>();
  const quotes: Array<CnbFixing["rates"][number]> = [];
  for (const row of rates ?? []) {
    const { currencyCode, amount, rate } = row;
    if (
      row.validFor !== validFor ||
      row.order !== order ||
      !isCurrency(currencyCode) ||
      seen.has(currencyCode) ||
      !positiveInt(amount) ||
      rate === undefined ||
      rate <= 0
    )
      return yield* malformed;
    seen.add(currencyCode);
    quotes.push({ code: currencyCode, quantity: amount, rate: BigDecimal.fromNumberUnsafe(rate) });
  }
  return { fixingDate: validFor, sequence: order, rates: quotes };
});

const timeout = "3 seconds";
const make = Effect.gen(function* () {
  const client = yield* CnbClient.make;
  const text = yield* CnbDailyTxt.make({ timeout });
  return ExchangeRates.of({
    fixing: Effect.fn("CnbDaily.fixing")(function* (date) {
      return yield* client["/exrates"].dailyUsingGET1({ query: { date } }).pipe(
        Effect.timeout(timeout),
        Effect.retry({ times: 1 }),
        Effect.flatMap((body) => parse(date, body)),
        Effect.catch((error) =>
          Effect.logWarning("CNB JSON failed", {
            date,
            reason: error !== undefined && "_tag" in error ? error._tag : "ProviderError",
          }).pipe(Effect.andThen(text.fixing(date))),
        ),
      );
    }),
  });
});

export const layerFetch = Layer.effect(ExchangeRates, make).pipe(
  Layer.provide(FetchHttpClient.layer),
);
