/**
 * `SecretBox` keyring from `KVITBIT_SECRETS_KEYS` (redacted, `kid:base64key,...`) and
 * `KVITBIT_SECRETS_ACTIVE_KID`. Both are optional at boot: without them every seal/open fails
 * with `no_key`, so imports and BYO address books are unavailable. A set but invalid ring fails boot.
 */

import { makeSecretBoxLayer } from "@kvitbit/adapters/crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { SecretBoxConfigSchema } from "./config";

export const SecretBoxLive = SecretBoxConfigSchema.pipe(
  Effect.map(makeSecretBoxLayer),
  Layer.unwrap,
);
