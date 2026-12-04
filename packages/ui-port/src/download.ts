import * as Option from "effect/Option";
import * as EffectString from "effect/String";

const pathSeparators = /[/\\]/g;
const encodedFilename = /filename\*\s*=\s*UTF-8''([^;]+)/i;
const quotedFilename = /filename\s*=\s*"([^"]*)"/i;
const bareFilename = /filename\s*=\s*([^;"\s]+)/i;

const decodeComponent = (value: string): string | null =>
  Option.getOrNull(Option.liftThrowable(decodeURIComponent)(value));

/** The server's file name from `Content-Disposition` (RFC 6266, `filename*` first), else `fallback`. */
export const dispositionFileName = ({
  header,
  fallback,
}: {
  readonly header: string | null;
  readonly fallback: string;
}): string => {
  if (header === null) return fallback;
  const encoded = encodedFilename.exec(header)?.[1];
  const decoded = encoded === undefined ? null : decodeComponent(EffectString.trim(encoded));
  const name = decoded ?? quotedFilename.exec(header)?.[1] ?? bareFilename.exec(header)?.[1];
  if (name === undefined) return fallback;
  const cleaned = EffectString.replace(pathSeparators, "-")(EffectString.trim(name));
  return cleaned === "" || cleaned === "." || cleaned === ".." ? fallback : cleaned;
};
