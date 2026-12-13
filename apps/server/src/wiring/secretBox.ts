/**
 * `SecretBox` keyring from `KVITBIT_SECRETS_KEYS` (redacted, `kid:base64key,...`) and
 * `KVITBIT_SECRETS_ACTIVE_KID`. Both are optional at boot: without them every seal/open fails
 * with `no_key`, so only BYO address books are unavailable. A set but invalid ring fails boot.
 */

import { makeSecretBoxLayer } from "@kvitbit/adapters/crypto";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import { InvalidRuntimeConfig, toConfigError } from "../config-contract";

const invalid = (field: string, reason: string) =>
  Fn.pipe(InvalidRuntimeConfig.make({ field, reason }), toConfigError, Effect.fail);

export const SecretBoxConfigSchema = Effect.gen(function* () {
  const keys = yield* Config.option(Config.Redacted("KVITBIT_SECRETS_KEYS"));
  const activeKid = yield* Config.option(Config.String("KVITBIT_SECRETS_ACTIVE_KID"));
  const presentKeys = Option.filter(keys, (value) =>
    Str.isNonEmpty(value.pipe(Redacted.value, Str.trim)),
  );
  const presentKid = activeKid.pipe(Option.map(Str.trim), Option.filter(Str.isNonEmpty));
  if (Option.isNone(presentKeys)) {
    return Option.none();
  }
  if (Option.isNone(presentKid)) {
    return yield* invalid(
      "KVITBIT_SECRETS_ACTIVE_KID",
      "KVITBIT_SECRETS_ACTIVE_KID must be set when KVITBIT_SECRETS_KEYS is set",
    );
  }
  return Option.some({ keys: presentKeys.value, activeKid: presentKid.value });
});

export const SecretBoxLive = SecretBoxConfigSchema.pipe(
  Effect.map(makeSecretBoxLayer),
  Layer.unwrap,
);
