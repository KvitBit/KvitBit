import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

// Expo's native TextDecoder supports Unicode encodings. Pohoda XML and some
// Czech CSV exports use the single-byte Windows-1250 code page.
const WINDOWS_1250 =
  "€�‚�„…†‡�‰Š‹ŚŤŽŹ�‘’“”•–—�™š›śťžź ˇ˘Ł¤Ą¦§¨©Ş«¬­®Ż°±˛ł´µ¶·¸ąş»Ľ˝ľżŔÁÂĂÄĹĆÇČÉĘËĚÍÎĎĐŃŇÓÔŐÖ×ŘŮÚŰÜÝŢßŕáâăäĺćçčéęëěíîďđńňóôőö÷řůúűüýţ˙";
const XML_ENCODING = /^<\?xml\s+[^?]*?\bencoding\s*=\s*["']([^"']+)["']/i;

class ExportDecodeFailed extends Schema.TaggedError<
  ExportDecodeFailed,
  { readonly brand: unique symbol }
>()("ExportDecodeFailed", { cause: Schema.Unknown }) {}

const windows1250 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) {
    text += byte < 128 ? String.fromCharCode(byte) : WINDOWS_1250[byte - 128];
  }
  return text;
};

const unicode = (bytes: Uint8Array, encoding: string) =>
  Effect.try({
    try: () => new TextDecoder(encoding, { fatal: true }).decode(bytes),
    catch: (cause) => ExportDecodeFailed.make({ cause }),
  });

const declaredEncoding = (bytes: Uint8Array) => {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  const prefix = new TextDecoder().decode(bytes.subarray(0, 256));
  const declared = XML_ENCODING.exec(prefix)?.[1];
  return declared === undefined ? undefined : Str.toLowerCase(declared);
};

export const decodeImportExport = Effect.fn("imports.decodeNativeExport")(function* (
  bytes: Uint8Array,
) {
  const encoding = declaredEncoding(bytes);
  if (encoding === "windows-1250" || encoding === "cp1250") return windows1250(bytes);
  if (encoding !== undefined) return yield* unicode(bytes, encoding);
  return yield* unicode(bytes, "utf-8").pipe(
    Effect.catch((error) =>
      Effect.logDebug("UTF-8 decoding failed; retrying as windows-1250", error).pipe(
        Effect.andThen(Effect.sync(() => windows1250(bytes))),
      ),
    ),
  );
});
