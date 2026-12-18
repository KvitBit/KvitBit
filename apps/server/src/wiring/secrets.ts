/**
 * HKDF-derived keys for `ShareLinkKeys`, `InvitationTokens`, and `BankMailTokens` from
 * `BETTER_AUTH_SECRET`, `KVITBIT_SHARE_KEY_VERSION`, and `APP_ORIGIN`.
 */

import type { ResolvedBankMailDomain } from "@kvitbit/config-contract";
import { InvitationTokens, ShareLinkKeys } from "@kvitbit/core";
import {
  type BankMailFeedId,
  BankMailToken,
  type InvitationId,
  type ShareToken,
} from "@kvitbit/domain/contract";
import { BankMailTokens } from "@kvitbit/domain/ports";
import { CryptoHasher } from "bun";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type ShareSecretsConfig, ShareSecretsConfigSchema } from "./config";

const trailingSlashes = /\/+$/;
const normalizeOrigin = Str.replace(trailingSlashes, "");

export class KeyDerivationError extends Schema.TaggedError<
  KeyDerivationError,
  { readonly brand: unique symbol }
>()("KeyDerivationError", { cause: Schema.Unknown }) {}

const encode = new TextEncoder();
const deriveKey = Effect.fn("deriveHmacKey")(function* (authSecret: string, info: string) {
  const key = yield* Effect.tryPromise({
    try: () =>
      crypto.subtle.importKey("raw", encode.encode(authSecret), "HKDF", false, ["deriveBits"]),
    catch: (cause) => KeyDerivationError.make({ cause }),
  });
  const bits = yield* Effect.tryPromise({
    try: () =>
      crypto.subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: encode.encode(info) },
        key,
        256,
      ),
    catch: (cause) => KeyDerivationError.make({ cause }),
  });
  return new Uint8Array(bits);
});

/** Derives a 32-byte share-link HMAC key for `version` via HKDF-SHA256. */
export const deriveShareLinkKey: {
  (version: number): (authSecret: string) => ReturnType<typeof deriveKey>;
  (authSecret: string, version: number): ReturnType<typeof deriveKey>;
} = Fn.dual(2, (authSecret: string, version: number) =>
  deriveKey(authSecret, `kvitbit/share-link/v${version}`),
);

/** Derives a 32-byte invitation token HMAC key via HKDF-SHA256. */
export const deriveInvitationTokenKey = (authSecret: string) =>
  deriveKey(authSecret, "kvitbit/invitation-token/v1");

/** Derives a 32-byte HMAC key for short-lived MCP PDF download URLs via HKDF-SHA256. */
export const derivePdfDownloadKey = (authSecret: string) =>
  deriveKey(authSecret, "kvitbit/mcp-pdf-download/v1");

/** Derives a 32-byte HMAC key for Bank Mail Feed routing tokens via HKDF-SHA256 (ADR-0015). */
export const deriveBankMailTokenKey = (authSecret: string) =>
  deriveKey(authSecret, "kvitbit/bank-mail-token/v1");

const BASE36_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

const encodeBase36Token = (bytes: Uint8Array): BankMailToken => {
  let out = "";
  for (let i = 0; i < 32; i++) {
    out += BASE36_ALPHABET[(bytes[i] ?? 0) % BASE36_ALPHABET.length];
  }
  return BankMailToken.make(out);
};

export const makeShareLinkKeysLayer = (config: ShareSecretsConfig) =>
  Layer.effect(
    ShareLinkKeys,
    Effect.gen(function* () {
      const origin = normalizeOrigin(config.appOrigin);
      const secret = yield* config.authSecret.pipe(
        Redacted.value,
        deriveShareLinkKey(config.shareKeyVersion),
      );
      return ShareLinkKeys.of({
        version: config.shareKeyVersion,
        secret,
        deliverySecret: Effect.fn("ShareLinkKeys.deliverySecret")((version: number) =>
          version === config.shareKeyVersion
            ? Effect.succeed(secret)
            : config.authSecret.pipe(Redacted.value, deriveShareLinkKey(version), Effect.orDie),
        ),
        pageUrl: (token: ShareToken) => `${origin}/s/${token}`,
        pdfUrl: (token: ShareToken) => `${origin}/api/v1/share/${token}/pdf`,
      });
    }),
  );

export const makeInvitationTokensLayer = (authSecret: Redacted.Redacted<string>) =>
  Layer.effect(
    InvitationTokens,
    Effect.gen(function* () {
      const key = yield* Fn.pipe(authSecret, Redacted.value, deriveInvitationTokenKey);
      return InvitationTokens.of({
        token: Effect.fn("InvitationTokens.token")((invitationId: InvitationId, epoch: number) =>
          Effect.sync(() =>
            new CryptoHasher("sha256", key).update(`${invitationId}:${epoch}`).digest("base64url"),
          ),
        ),
      });
    }),
  );

const hashBankMailToken = Effect.fn("BankMailTokens.hash")((token: BankMailToken) =>
  Effect.sync(() => new CryptoHasher("sha256").update(token).digest("hex")),
);

const makeBankMailTokensLayerImpl = (
  authSecret: Redacted.Redacted<string>,
  bankMail: ResolvedBankMailDomain,
) => {
  if (!bankMail.configured) {
    return Layer.succeed(
      BankMailTokens,
      BankMailTokens.of({
        domain: null,
        derive: Effect.fn("BankMailTokens.derive")(() =>
          Effect.die(
            new Error("BankMailTokens.derive requires a configured KVITBIT_BANK_MAIL_DOMAIN"),
          ),
        ),
        hash: hashBankMailToken,
      }),
    );
  }
  const { domain } = bankMail;
  return Layer.effect(
    BankMailTokens,
    Effect.gen(function* () {
      const key = yield* Fn.pipe(authSecret, Redacted.value, deriveBankMailTokenKey);
      return BankMailTokens.of({
        domain,
        derive: Effect.fn("BankMailTokens.derive")((feedId: BankMailFeedId, tokenEpoch: number) =>
          Effect.sync(() => {
            const digest = new CryptoHasher("sha256", key)
              .update(`${feedId}:${tokenEpoch}`)
              .digest();
            const token = encodeBase36Token(digest);
            const tokenHash = new CryptoHasher("sha256").update(token).digest("hex");
            return { token, address: `bank.${token}@${domain}`, tokenHash };
          }),
        ),
        hash: hashBankMailToken,
      });
    }),
  );
};

export const makeBankMailTokensLayer: {
  (
    bankMail: ResolvedBankMailDomain,
  ): (authSecret: Redacted.Redacted<string>) => ReturnType<typeof makeBankMailTokensLayerImpl>;
  (
    authSecret: Redacted.Redacted<string>,
    bankMail: ResolvedBankMailDomain,
  ): ReturnType<typeof makeBankMailTokensLayerImpl>;
} = Fn.dual(2, makeBankMailTokensLayerImpl);

export const ShareLinkKeysLive = ShareSecretsConfigSchema.pipe(
  Effect.map(makeShareLinkKeysLayer),
  Layer.unwrap,
);

export const InvitationTokensLive = ShareSecretsConfigSchema.pipe(
  Effect.map((cfg) => makeInvitationTokensLayer(cfg.authSecret)),
  Layer.unwrap,
);

export const BankMailTokensLive = ShareSecretsConfigSchema.pipe(
  Effect.map((cfg) => makeBankMailTokensLayer(cfg.authSecret, cfg.bankMail)),
  Layer.unwrap,
);
