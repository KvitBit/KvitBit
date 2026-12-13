/** Compact JWS signing for the VAPID (ES256) and Google service-account (RS256) assertions. */
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Schema from "effect/Schema";
import { subtle, utf8 } from "./shared";

const JwtPart = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite])),
);
export type JwtPart = typeof JwtPart.Type;

const encodePart = (part: JwtPart) =>
  Schema.encodeEffect(JwtPart)(part).pipe(Effect.orDie, Effect.map(Base64Url.encode));

/** `header.claims.signature`, signed with `algorithm` over the ASCII signing input. */
export const signJwt = Effect.fn("Jwt.sign")(function* (input: {
  readonly header: JwtPart;
  readonly claims: JwtPart;
  readonly key: CryptoKey;
  readonly algorithm: Parameters<SubtleCrypto["sign"]>[0];
}) {
  const header = yield* encodePart(input.header);
  const claims = yield* encodePart(input.claims);
  const unsigned = `${header}.${claims}`;
  const signature = yield* subtle((c) => c.sign(input.algorithm, input.key, utf8(unsigned)));
  return `${unsigned}.${Base64Url.encode(new Uint8Array(signature))}`;
});
