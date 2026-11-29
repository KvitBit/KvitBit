import { describe, expect, test } from "bun:test";
import { Invalid, Unavailable } from "@kvitbit/domain/contract";
import type { RegistryRecord } from "@kvitbit/domain/ports";
import { CompanyRegistry } from "@kvitbit/domain/ports";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import {
  isValidIco,
  RegistryLookup,
  TRADE_REGISTER_ENTRY,
} from "../../../src/modules/workspaces/registry";
import { FakeCompanyRegistry } from "../../../src/testing";

const record: RegistryRecord = {
  name: "Acme s.r.o.",
  address: { street: "Hlavní 1", city: "Praha", postalCode: "11000", country: "CZ" },
  dic: "CZ27074358",
  legalForm: "112",
  registerEntry: null,
  terminatedOn: null,
};

const run = <A, E>(effect: Effect.Effect<A, E, RegistryLookup | FakeCompanyRegistry>) =>
  Effect.runPromiseExit(
    effect.pipe(
      Effect.provide(
        Layer.merge(
          RegistryLookup.layer.pipe(
            Layer.provideMerge(FakeCompanyRegistry.layer({ "27074358": record })),
          ),
          TestClock.layer(),
        ),
      ),
    ),
  );

describe("RegistryLookup", () => {
  test("isValidIco applies the mod-11 checksum", () => {
    expect(isValidIco("27074358")).toBe(true);
    expect(isValidIco("27074359")).toBe(false);
    expect(isValidIco("2707435")).toBe(false);
    expect(isValidIco("2707435a")).toBe(false);
  });

  test("checksum failure is Invalid{ico.checksum} with no registry call", async () => {
    const exit = await run(
      Effect.gen(function* () {
        const error = yield* Effect.flip((yield* RegistryLookup).lookup("27074359"));
        return [error, yield* Ref.get((yield* FakeCompanyRegistry).lookups)] as const;
      }),
    );
    const [error, lookups] = Exit.isSuccess(exit) ? exit.value : [undefined, undefined];
    expect(error).toBeInstanceOf(Invalid);
    expect(error?._tag === "Invalid" ? error.issues[0]?.code : undefined).toBe("ico.checksum");
    expect(lookups).toEqual([]);
  });

  test("caches hits and misses for 24 hours, then refetches", async () => {
    const exit = await run(
      Effect.gen(function* () {
        const lookup = yield* RegistryLookup;
        const fake = yield* FakeCompanyRegistry;
        const first = yield* lookup.lookup("27074358");
        yield* lookup.lookup("27074358");
        const missing = yield* lookup.lookup("25596641");
        yield* lookup.lookup("25596641");
        yield* TestClock.adjust(Duration.hours(24));
        yield* lookup.lookup("27074358");
        return { first, missing, lookups: yield* Ref.get(fake.lookups) };
      }),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    if (!Exit.isSuccess(exit)) return;
    expect(exit.value.first).toEqual({ ico: "27074358", ...record });
    expect(exit.value.missing).toBeNull();
    expect(exit.value.lookups).toEqual(["27074358", "25596641", "27074358"]);
  });

  test("registry failure is Unavailable{company_registry} and is not cached", async () => {
    const exit = await run(
      Effect.gen(function* () {
        const lookup = yield* RegistryLookup;
        const fake = yield* FakeCompanyRegistry;
        yield* Ref.set(fake.unavailable, true);
        const error = yield* Effect.flip(lookup.lookup("27074358"));
        yield* Ref.set(fake.unavailable, false);
        const after = yield* lookup.lookup("27074358");
        return { error, after };
      }),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    if (!Exit.isSuccess(exit)) return;
    expect(exit.value.error).toEqual(Unavailable.make({ dependency: "company_registry" }));
    expect(exit.value.after?.name).toBe("Acme s.r.o.");
  });

  test("lookups are serialized: a second IČO waits until the first registry call returns", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const started = yield* Ref.make<ReadonlyArray<string>>([]);
        const registry = Layer.succeed(CompanyRegistry, {
          lookup: (ico: string) =>
            Effect.gen(function* () {
              yield* Ref.update(started, (all) => [...all, ico]);
              if (ico === "27074358") yield* Deferred.await(gate);
              return record;
            }),
        });
        return yield* Effect.gen(function* () {
          const lookup = yield* RegistryLookup;
          const first = yield* Effect.forkChild(lookup.lookup("27074358"));
          const second = yield* Effect.forkChild(lookup.lookup("25596641"));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          const whileGated = yield* Ref.get(started);
          yield* Deferred.succeed(gate, undefined);
          yield* Fiber.join(first);
          yield* Fiber.join(second);
          return { whileGated, all: yield* Ref.get(started) };
        }).pipe(Effect.provide(RegistryLookup.layer.pipe(Layer.provide(registry))));
      }),
    );
    expect(result.whileGated).toEqual(["27074358"]);
    expect(result.all).toEqual(["27074358", "25596641"]);
  });

  test("prefills localized trade-register text for unregistered sole traders without poisoning the cache", async () => {
    const trader: RegistryRecord = {
      name: "Jana Ukázková",
      address: { street: "Masarykova 12", city: "Brno", postalCode: "60200", country: "CZ" },
      dic: null,
      legalForm: "101",
      registerEntry: null,
      tradeRegister: true,
      terminatedOn: null,
    };
    const { tradeRegister: _, ...baseTrader } = trader;
    const fallback101: RegistryRecord = {
      ...baseTrader,
      name: "Petr Živnostník",
    };
    const excluded101: RegistryRecord = {
      ...trader,
      name: "Karel Mimo RŽP",
      tradeRegister: false,
    };
    const registeredTrader: RegistryRecord = {
      ...trader,
      name: "Eva Zapsaná",
      registerEntry: "A 1234/MSPH",
      tradeRegister: true,
    };
    const fixtures = {
      "10079190": trader,
      "25596641": fallback101,
      "27082440": excluded101,
      "45274649": registeredTrader,
    };

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const lookup = yield* RegistryLookup;
        const fake = yield* FakeCompanyRegistry;
        const cs = yield* lookup.lookup("10079190", "cs");
        const en = yield* lookup.lookup("10079190", "en");
        const fallback = yield* lookup.lookup("25596641", "en");
        const excluded = yield* lookup.lookup("27082440", "cs");
        const registered = yield* lookup.lookup("45274649", "en");
        return { cs, en, fallback, excluded, registered, lookups: yield* Ref.get(fake.lookups) };
      }).pipe(
        Effect.provide(
          Layer.merge(
            RegistryLookup.layer.pipe(Layer.provideMerge(FakeCompanyRegistry.layer(fixtures))),
            TestClock.layer(),
          ),
        ),
      ),
    );

    expect(result.cs?.registerEntry).toBe(TRADE_REGISTER_ENTRY.cs);
    expect(result.en?.registerEntry).toBe(TRADE_REGISTER_ENTRY.en);
    // Same IČO looked up in cs then en hits the cache once.
    expect(result.lookups).toEqual(["10079190", "25596641", "27082440", "45274649"]);
    expect(result.fallback?.registerEntry).toBe(TRADE_REGISTER_ENTRY.en);
    expect(result.excluded?.registerEntry).toBeNull();
    expect(result.registered?.registerEntry).toBe("A 1234/MSPH");
  });
});
