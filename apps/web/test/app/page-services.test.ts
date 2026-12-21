/**
 * ADR-0014 guarding layer 1: a page operation may require `LocalStore` and nothing else. These
 * type assertions fail `typecheck` if `apiCommand`, `defineApiCommand` or `request` ever accept
 * an effect that needs the transport (`KvitbitApi`, `HttpClient`) or the shell's `LocalSession`.
 */
import { describe, expectTypeOf, test } from "bun:test";
import type { KvitbitApi } from "@kvitbit/ui-port/api/transport";
import type { LocalSession, LocalStore, OnlineClient } from "@kvitbit/ui-port/local";
import type * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type { Client, PageServices, request } from "../../src/app/api";
import type { apiCommand, defineApiCommand } from "../../src/app/commands";
import type { ViewerPreferences } from "../../src/app/viewer-preferences";

/** The effect argument `apiCommand(message, name, effect)` accepts. */
type ApiCommandEffect = Parameters<typeof apiCommand<"Done">>[2];
/** What `defineApiCommand`'s `execute` may return. */
type ExecuteEffect = ReturnType<
  Parameters<typeof defineApiCommand<Record<never, never>, "Done">>[0]["execute"]
>;
/** The effect `request(call, onSuccess, onFailure)` returns. */
type RequestEffect = ReturnType<typeof request<number, never, "Done">>;

type Needs<R> = Effect.Effect<"Done", never, R>;

describe("page services", () => {
  test("page operations require only LocalStore and ViewerPreferences", () => {
    expectTypeOf<PageServices>().toEqualTypeOf<LocalStore | ViewerPreferences>();
    expectTypeOf<Needs<LocalStore>>().toExtend<ApiCommandEffect>();
    expectTypeOf<Needs<ViewerPreferences>>().toExtend<ApiCommandEffect>();
    expectTypeOf<Needs<KvitbitApi>>().not.toExtend<ApiCommandEffect>();
    expectTypeOf<Needs<HttpClient.HttpClient>>().not.toExtend<ApiCommandEffect>();
    expectTypeOf<Needs<LocalSession>>().not.toExtend<ApiCommandEffect>();
    expectTypeOf<Needs<KvitbitApi>>().not.toExtend<ExecuteEffect>();
    expectTypeOf<Needs<HttpClient.HttpClient>>().not.toExtend<ExecuteEffect>();
    expectTypeOf<RequestEffect>().toEqualTypeOf<Effect.Effect<"Done", never, LocalStore>>();
  });

  test("the online client lacks the endpoints LocalStore owns", () => {
    expectTypeOf<Client>().toEqualTypeOf<OnlineClient>();
    expectTypeOf<Client["contacts"]>().not.toHaveProperty("search");
    expectTypeOf<Client["contacts"]>().not.toHaveProperty("create");
    expectTypeOf<Client["documents"]>().not.toHaveProperty("createDraft");
    expectTypeOf<Client["documents"]>().toHaveProperty("edit");
    expectTypeOf<Client["contacts"]>().toHaveProperty("archive");
  });
});
