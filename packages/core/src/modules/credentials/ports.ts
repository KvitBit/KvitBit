/**
 * Narrow driven port for generating cryptographic API key material (`kvb_<id>_<secret>`).
 * Adapters provide the live CSPRNG + SHA-256 implementation; `TestCore` uses the fake below.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as EffectString from "effect/String";
import { sha256Hex } from "../../shared/hash";
import { type IdGenerator, newId } from "../../shared/ids";

export interface IssuedApiKey {
  readonly keyId: string;
  readonly token: string;
  readonly hash: string;
  readonly prefix: string;
  readonly start: string;
}

export class ApiKeyGenerator extends Context.Service<
  ApiKeyGenerator,
  {
    readonly generate: Effect.Effect<IssuedApiKey>;
  }
>()("@kvitbit/core/modules/credentials/ports/ApiKeyGenerator") {}

export const ApiKeyGeneratorFake: Layer.Layer<ApiKeyGenerator, never, IdGenerator> = Layer.effect(
  ApiKeyGenerator,
  Effect.gen(function* () {
    const ids = yield* Effect.context<IdGenerator>();
    return ApiKeyGenerator.of({
      generate: Effect.gen(function* () {
        const raw = yield* Effect.provide(newId(), ids);
        const keyId = EffectString.slice(0, 12)(EffectString.replaceAll("-", "")(raw));
        const secret = yield* Effect.provide(newId(), ids);
        const prefix = "kvb_";
        const start = `${prefix}${keyId}`;
        const token = `${start}_${secret}`;
        const hash = yield* sha256Hex(token);
        return { keyId, token, hash, prefix, start };
      }),
    });
  }),
);
