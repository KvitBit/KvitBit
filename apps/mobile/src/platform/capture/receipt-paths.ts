import * as Option from "effect/Option";
import * as EffectString from "effect/String";

/** Receipt bytes live at `<document>/expense-capture/<user>/<key>/<name>`. */
export const RECEIPT_ROOT = "expense-capture";
/** Per-user directory for bytes that are not yet complete; never referenced by a job. */
export const STAGING_SEGMENT = ".staging";

export interface ReceiptLocation {
  readonly user: string;
  readonly key: string;
  readonly name: string;
}

const FILE_SCHEME = "file://";
const decode = Option.liftThrowable(decodeURIComponent);
const UNSAFE_SEGMENT = /[/\\\0]/;
const QUERY_OR_FRAGMENT = /[?#]/;
const SEPARATORS = /[/\\\0]/g;

/** A single path segment that can neither climb nor nest. */
export const isSafeSegment = (segment: string): boolean =>
  segment !== "" && segment !== "." && segment !== ".." && !UNSAFE_SEGMENT.test(segment);

/** A user or key segment; keys never name the staging area. */
export const isSafeKey = (segment: string): boolean =>
  isSafeSegment(segment) && segment !== STAGING_SEGMENT;

// Expo percent-encodes path characters, so compare decoded paths. A raw `?` or `#`
// would start a query or fragment, which a receipt file URI never has.
const decodedPath = (uri: string): Option.Option<string> =>
  EffectString.startsWith(FILE_SCHEME)(uri) && !QUERY_OR_FRAGMENT.test(uri)
    ? decode(EffectString.slice(FILE_SCHEME.length)(uri))
    : Option.none();

const trimTrailingSlash = (path: string): string =>
  EffectString.endsWith("/")(path) ? EffectString.slice(0, -1)(path) : path;

const keepId = (location: ReceiptLocation): string => `${location.key}/${location.name}`;

export interface ReceiptPaths {
  /** Owner, key and name of a ref exactly three safe segments below the receipt root. */
  readonly locate: (ref: string) => Option.Option<ReceiptLocation>;
  /** Whether `ref` is the receipt path for exactly this user and key. */
  readonly owns: (userId: string, key: string, ref: string) => boolean;
  /** Whether a file under `userId`'s directory is named by one of `refs`. */
  readonly referencedBy: (userId: string, refs: ReadonlySet<string>) => (uri: string) => boolean;
}

/** Receipt path rules relative to the app's document directory URI. */
export const receiptPaths = (documentUri: string): ReceiptPaths => {
  const prefix = Option.map(decodedPath(documentUri), rootPrefix);
  const locate = (ref: string) => locateBelow(prefix, ref);
  return {
    locate,
    owns: (userId, key, ref) =>
      Option.exists(locate(ref), (location) => location.user === userId && location.key === key),
    referencedBy: (userId, refs) => keepReferenced(locate, userId, refs),
  };
};

const rootPrefix = (root: string): string => `${trimTrailingSlash(root)}/${RECEIPT_ROOT}/`;

const locateBelow = (prefix: Option.Option<string>, ref: string): Option.Option<ReceiptLocation> =>
  Option.gen(function* () {
    const root = yield* prefix;
    const path = yield* decodedPath(ref);
    if (!EffectString.startsWith(root)(path)) return yield* Option.none();
    return yield* toLocation(EffectString.split("/")(EffectString.slice(root.length)(path)));
  });

const toLocation = (parts: ReadonlyArray<string>): Option.Option<ReceiptLocation> => {
  const [user = "", key = "", name = ""] = parts;
  const valid = parts.length === 3 && isSafeKey(user) && isSafeKey(key) && isSafeSegment(name);
  return valid ? Option.some({ user, key, name }) : Option.none();
};

// A raw match also keeps a file whose URI this module cannot parse.
const keepReferenced = (
  locate: (ref: string) => Option.Option<ReceiptLocation>,
  userId: string,
  refs: ReadonlySet<string>,
): ((uri: string) => boolean) => {
  const kept = new Set<string>();
  for (const ref of refs) {
    const location = locate(ref);
    if (Option.isSome(location) && location.value.user === userId) {
      kept.add(keepId(location.value));
    }
  }
  const keeps = (location: ReceiptLocation) =>
    location.user === userId && kept.has(keepId(location));
  return (uri) => refs.has(uri) || Option.exists(locate(uri), keeps);
};

/** The multipart uploader uses the last URI segment as the filename. */
export const resolveReceiptFilename = (name: string): string => {
  const basename = EffectString.trim(EffectString.replace(SEPARATORS, "-")(name));
  return basename === "" || basename === "." || basename === ".." ? "receipt" : basename;
};
