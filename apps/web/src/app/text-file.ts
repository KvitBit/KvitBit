/** Reads an uploaded text file (EPO and ISDOC XML, CSV, vCard) in its declared encoding. */
import * as Effect from "effect/Effect";

import { failureFromUnknown } from "./api";

const xmlEncoding = /^<\?xml\s+[^?]*?\bencoding\s*=\s*["']([^"']+)["']/i;

const declaredEncoding = (bytes: Uint8Array): string | undefined => {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return xmlEncoding.exec(new TextDecoder().decode(bytes.subarray(0, 256)))?.[1];
};

const decodeText = Effect.fn("decodeText")((buffer: ArrayBuffer) => {
  const bytes = new Uint8Array(buffer);
  const declared = declaredEncoding(bytes);
  const decode = (encoding: string) =>
    Effect.try({
      try: () => new TextDecoder(encoding, { fatal: true }).decode(bytes),
      catch: failureFromUnknown,
    });
  // Unlabelled CSV exports and older EPO files can use the Czech Windows code page.
  return declared === undefined
    ? decode("utf-8").pipe(
        Effect.catch((error) =>
          Effect.logDebug("UTF-8 decoding failed; retrying as windows-1250", error).pipe(
            Effect.andThen(decode("windows-1250")),
          ),
        ),
      )
    : decode(declared);
});

export const readTextFile = (file: File) =>
  Effect.tryPromise({
    try: () => file.arrayBuffer(),
    catch: failureFromUnknown,
  }).pipe(
    Effect.flatMap(decodeText),
    Effect.map((content) => ({ name: file.name, content })),
  );
