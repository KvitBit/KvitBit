import { describe, expect, test } from "bun:test";
import { SecretBox, type SecretBoxError } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Base64 from "effect/encoding/Base64";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  makeSecretBox,
  makeSecretBoxLayer,
  parseKeyring,
  type SecretBoxKeyringError,
} from "../../src/crypto";

const keyOf = (fill: number) => Base64.encode(new Uint8Array(32).fill(fill));
const aad = { workspaceId: "ws_1", bookId: "book_1" };
const secret = Redacted.make("hunter2:ž");

const EnvelopeJson = Schema.fromJsonString(
  Schema.Struct({
    v: Schema.Finite,
    kid: Schema.String,
    iv: Schema.String,
    ct: Schema.optional(Schema.String),
  }),
);
type EnvelopeFields = typeof EnvelopeJson.Type;

const run = Effect.runPromise;
const envelopeOf = (fields: EnvelopeFields) =>
  Schema.encodeEffect(EnvelopeJson)(fields).pipe(Effect.map(Base64.encode), run);
const fieldsOf = (envelope: string) =>
  run(
    Base64.decodeString(envelope).pipe(
      Effect.fromResult,
      Effect.flatMap(Schema.decodeEffect(EnvelopeJson)),
    ),
  );

const boxFor = (raw: string, activeKid: string) =>
  parseKeyring(Redacted.make(raw), activeKid).pipe(
    Effect.map((ring) => makeSecretBox(Option.some(ring))),
    run,
  );

const reasonOf = (effect: Effect.Effect<unknown, SecretBoxError | SecretBoxKeyringError>) =>
  run(
    effect.pipe(
      Effect.as("ok"),
      Effect.catchTags({
        SecretBoxError: (error) => Effect.succeed(error.reason),
        SecretBoxKeyringError: () => Effect.succeed("keyring"),
      }),
    ),
  );

describe("SecretBox", () => {
  test("round-trips under the same AAD with a v1 envelope", async () => {
    const box = await boxFor(`k1:${keyOf(1)}`, "k1");
    const envelope = await run(box.seal(aad, secret));
    const fields = await fieldsOf(envelope);
    expect(fields).toMatchObject({ v: 1, kid: "k1" });
    expect(Result.map(Base64.decode(fields.iv), (iv) => iv.length)).toEqual(Result.succeed(12));
    const opened = await run(box.open(aad, envelope));
    expect(opened.pipe(Redacted.value)).toBe("hunter2:ž");
  });

  test("uses a fresh IV per seal", async () => {
    const box = await boxFor(`k1:${keyOf(1)}`, "k1");
    const a = await fieldsOf(await run(box.seal(aad, secret)));
    const b = await fieldsOf(await run(box.seal(aad, secret)));
    expect(a.iv).not.toBe(b.iv);
  });

  test("rejects another workspace or book as auth_failed", async () => {
    const box = await boxFor(`k1:${keyOf(1)}`, "k1");
    const envelope = await run(box.seal(aad, secret));
    expect(await reasonOf(box.open({ ...aad, bookId: "book_2" }, envelope))).toBe("auth_failed");
    expect(await reasonOf(box.open({ ...aad, workspaceId: "ws_2" }, envelope))).toBe("auth_failed");
  });

  test("rejects a tampered ciphertext as auth_failed", async () => {
    const box = await boxFor(`k1:${keyOf(1)}`, "k1");
    const fields = await fieldsOf(await run(box.seal(aad, secret)));
    const ct = Result.getOrThrow(Base64.decode(fields.ct ?? ""));
    ct[0] = (ct[0] ?? 0) ^ 1;
    const tampered = await envelopeOf({ ...fields, ct: Base64.encode(ct) });
    expect(await reasonOf(box.open(aad, tampered))).toBe("auth_failed");
  });

  test("reports an unknown kid", async () => {
    const sealer = await boxFor(`k9:${keyOf(9)}`, "k9");
    const opener = await boxFor(`k1:${keyOf(1)}`, "k1");
    const envelope = await run(sealer.seal(aad, secret));
    expect(await reasonOf(opener.open(aad, envelope))).toBe("unknown_kid");
  });

  const iv12 = Base64.encode(new Uint8Array(12));
  test.each([
    ["not base64", Promise.resolve("%%%")],
    ["not json", Promise.resolve(Base64.encode("nope"))],
    ["wrong version", envelopeOf({ v: 2, kid: "k1", iv: iv12, ct: "AAAA" })],
    ["missing ct", envelopeOf({ v: 1, kid: "k1", iv: iv12 })],
    ["short iv", envelopeOf({ v: 1, kid: "k1", iv: Base64.encode(new Uint8Array(4)), ct: "AAAA" })],
  ])("rejects a malformed envelope (%s)", async (_label, envelope) => {
    const box = await boxFor(`k1:${keyOf(1)}`, "k1");
    expect(await reasonOf(box.open(aad, await envelope))).toBe("malformed");
  });

  test("opens old-kid envelopes after the active kid rotates", async () => {
    const before = await boxFor(`k1:${keyOf(1)}`, "k1");
    const old = await run(before.seal(aad, secret));
    const after = await boxFor(` k2:${keyOf(2)} , k1:${keyOf(1)} `, "k2");
    const reopened = await run(after.open(aad, old));
    expect(reopened.pipe(Redacted.value)).toBe("hunter2:ž");
    const fresh = await fieldsOf(await run(after.seal(aad, secret)));
    expect(fresh.kid).toBe("k2");
  });

  test("fails with no_key without a keyring", async () => {
    const box = makeSecretBox(Option.none());
    expect(await reasonOf(box.seal(aad, secret))).toBe("no_key");
    expect(await reasonOf(box.open(aad, "x"))).toBe("no_key");
  });

  test.each([
    ["missing kid", `:${keyOf(1)}`, "k1"],
    ["missing key", "k1", "k1"],
    ["short key", `k1:${Base64.encode(new Uint8Array(16))}`, "k1"],
    ["duplicate kid", `k1:${keyOf(1)},k1:${keyOf(2)}`, "k1"],
    ["inactive kid", `k1:${keyOf(1)}`, "k2"],
  ])("rejects a bad keyring (%s)", async (_label, raw, kid) => {
    const exit = await Effect.runPromiseExit(parseKeyring(Redacted.make(raw), kid));
    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("layer builds from config and from no config", async () => {
    const program = Effect.gen(function* () {
      const box = yield* SecretBox;
      return yield* box.seal(aad, secret);
    });
    const configured = makeSecretBoxLayer(
      Option.some({ keys: Redacted.make(`k1:${keyOf(1)}`), activeKid: "k1" }),
    );
    const sealed = await program.pipe(Effect.provide(configured), run);
    expect((await fieldsOf(sealed)).kid).toBe("k1");
    expect(await program.pipe(Effect.provide(makeSecretBoxLayer(Option.none())), reasonOf)).toBe(
      "no_key",
    );
  });
});
