import type { PushSender } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export type PushSenderService = PushSender["Service"];

/** A WebCrypto call that never fails on valid inputs; a failure is a defect. */
export const subtle = <A>(run: (crypto: SubtleCrypto) => Promise<A>): Effect.Effect<A> =>
  Effect.promise(() => run(globalThis.crypto.subtle));

/** Copies into a fresh `ArrayBuffer`-backed view, the type WebCrypto accepts. */
export const bytes = (input: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(input.byteLength);
  out.set(input instanceof Uint8Array ? input : new Uint8Array(input));
  return out;
};

export const utf8 = (text: string): Uint8Array<ArrayBuffer> =>
  bytes(new TextEncoder().encode(text));

export const concat = (...parts: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(Arr.reduce(parts, 0, (n, p) => n + p.byteLength));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
};

/** The push payload every transport delivers: generic text plus opaque ids (ADR-0010). */
export const pushPayload = (message: {
  readonly title: string;
  readonly body: string;
  readonly data: {
    readonly notificationId: string;
    readonly resourceType: string | null;
    readonly resourceId: string | null;
  };
}) => ({
  title: message.title,
  body: message.body,
  data: {
    notificationId: message.data.notificationId,
    resourceType: message.data.resourceType ?? "",
    resourceId: message.data.resourceId ?? "",
  },
});

const PushPayloadJson = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.String,
    body: Schema.String,
    data: Schema.Struct({
      notificationId: Schema.String,
      resourceType: Schema.String,
      resourceId: Schema.String,
    }),
  }),
);

/** The JSON text of `pushPayload(message)`. */
export const pushPayloadJson = (
  message: Parameters<typeof pushPayload>[0],
): Effect.Effect<string> =>
  Effect.orDie(Schema.encodeEffect(PushPayloadJson)(pushPayload(message)));
