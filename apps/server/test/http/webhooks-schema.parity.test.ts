/**
 * `/api/v1/webhooks.schema.json` serves the contract's `webhooksJsonSchema` under the public
 * metadata quota, and the delivery workflow's retry schedule waits exactly the delays the
 * webhooks guide derives from `WEBHOOK_RETRY`.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  WEBHOOKS_SCHEMA_PATH,
  webhookRetryDelays,
  webhooksJsonSchema,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { DEFAULT_DELIVERY_RETRY_SCHEDULE } from "../../src/runtime/workflows";
import { type Harness, makeHarness } from "./harness";

setDefaultTimeout(15_000);

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.dispose();
  harness = undefined;
});

describe("webhooks JSON Schema route parity", () => {
  test("serves webhooksJsonSchema as application/schema+json under the metadata quota", async () => {
    harness = makeHarness();
    const response = await harness.fetch(WEBHOOKS_SCHEMA_PATH);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/schema+json");
    expect(response.headers.get("ratelimit-policy")).toBe('"public-metadata";q=120;w=60');
    expect(await response.json()).toEqual(webhooksJsonSchema);
  });

  test("answers other methods with 405 like the OpenAPI document", async () => {
    harness = makeHarness();
    const response = await harness.fetch(WEBHOOKS_SCHEMA_PATH, { method: "POST" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, HEAD");
  });
});

describe("webhook retry schedule parity", () => {
  test("the delivery workflow's schedule waits exactly webhookRetryDelays()", async () => {
    const waits = await Effect.runPromise(
      Effect.gen(function* () {
        const step = yield* Schedule.toStep(DEFAULT_DELIVERY_RETRY_SCHEDULE);
        const next = (at: number) =>
          step(at, undefined).pipe(Effect.catchIf(Cause.isDone, () => Effect.succeed(null)));
        const delays: Array<number> = [];
        let elapsed = 0;
        let decision = yield* next(elapsed);
        while (decision !== null) {
          const delay = Duration.toMillis(decision[1]);
          delays.push(delay);
          elapsed += delay;
          decision = yield* next(elapsed);
        }
        return delays;
      }),
    );
    expect(waits).toEqual(Arr.map(webhookRetryDelays(), (seconds) => seconds * 1000));
  });
});
