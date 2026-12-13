import { expect, test } from "bun:test";
import { IsoDate } from "@kvitbit/domain/contract";
import { ExchangeRates } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { CnbDaily } from "../../src/fx";
import { FRIDAY_FEED, type Reply, scriptedFetch } from "./support";

const date = "2026-11-22";
const row = { validFor: "2026-11-20", order: 223, amount: 100, currencyCode: "JPY", rate: 15.123 };
const json = (...rates: ReadonlyArray<unknown>) => ({
  body: Effect.runSync(Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))({ rates })),
});
const run = (api: Reply, text: Reply = new Error("unexpected fallback")) => {
  const { fetch, calls } = scriptedFetch({ [date]: api, "22.11.2026": text });
  const result = Effect.runPromise(
    Effect.gen(function* () {
      return yield* (yield* ExchangeRates).fixing(IsoDate.make(date));
    }).pipe(
      Effect.provide(CnbDaily.layerFetch),
      Effect.provideService(FetchHttpClient.Fetch, fetch),
      Effect.result,
    ),
  );
  return { result, calls };
};

test("JSON uses ISO request dates and preserves Friday's fixing and currency units", async () => {
  const { result, calls } = run(json(row));
  const answer = await result;
  if (answer._tag === "Failure") throw answer.failure;
  expect(Arr.map(calls, (url) => url.href)).toEqual([
    "https://api.cnb.cz/cnbapi/exrates/daily?date=2026-11-22",
  ]);
  expect<unknown>(answer.success).toEqual({
    fixingDate: "2026-11-20",
    sequence: 223,
    rates: [{ code: "JPY", quantity: 100, rate: BigDecimal.fromNumberUnsafe(15.123) }],
  });
});

test("retries a failed JSON request once then switches hosts and date syntax", async () => {
  const { result, calls } = run({ status: 503, body: "down" }, { body: FRIDAY_FEED });
  expect(await result).toMatchObject({ _tag: "Success", success: { fixingDate: "2026-11-20" } });
  expect(Arr.map(calls, (url) => url.hostname)).toEqual(["api.cnb.cz", "api.cnb.cz", "www.cnb.cz"]);
});

test("rejects malformed or inconsistent JSON and never accepts a future fallback", async () => {
  await Promise.all(
    Arr.map(
      [
        json(),
        { body: "{}" },
        json({ ...row, rate: undefined }),
        json({ ...row, currencyCode: "invalid" }),
        json({ ...row, validFor: "2026-02-30" }),
        json({ ...row, order: 0 }),
        json(row, row),
        json({ ...row, amount: 0 }),
        json({ ...row, rate: -1 }),
        json({ ...row, validFor: "2026-11-23" }),
        json(row, { ...row, currencyCode: "EUR", order: 222 }),
        json(row, { ...row, currencyCode: "EUR", validFor: "2026-11-19" }),
      ],
      async (reply) => {
        const { result } = run(reply, { body: Str.replace("20.11", "23.11")(FRIDAY_FEED) });
        expect(await result).toMatchObject({
          _tag: "Failure",
          failure: { _tag: "RatesUnavailable" },
        });
      },
    ),
  );
});

test("both endpoints offline returns RatesUnavailable", async () => {
  const { result } = run(new TypeError("offline"), new TypeError("offline"));
  expect(await result).toMatchObject({ _tag: "Failure", failure: { _tag: "RatesUnavailable" } });
});

test("the generated client rejects invalid wire types and handles an empty 404", async () => {
  await Promise.all(
    Arr.map([json({ ...row, amount: "100" }), { status: 404, body: "" }], async (api) => {
      const { result, calls } = run(api, { body: FRIDAY_FEED });
      expect(await result).toMatchObject({
        _tag: "Success",
        success: { fixingDate: "2026-11-20" },
      });
      expect(calls.at(-1)?.hostname).toBe("www.cnb.cz");
    }),
  );
});
