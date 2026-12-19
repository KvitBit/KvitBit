/**
 * Shared loader for the newest published Android release metadata in `MobileStorage`.
 */
import { ReleaseInfo } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { latestRelease, releasePrefix } from "./layout";
import type { MobileStorageService } from "./storage";

const releaseInfoKeyPattern = /^mobile\/releases\/[^/]+\/release\.json$/;
const decodeReleaseInfo = Schema.decodeEffect(Schema.fromJsonString(ReleaseInfo));

export type LatestReleaseLookup =
  | { readonly _tag: "Found"; readonly release: ReleaseInfo }
  | { readonly _tag: "Empty" }
  | { readonly _tag: "Unavailable" }
  | { readonly _tag: "Malformed" };

const readOneRelease = Effect.fnUntraced(function* (storage: MobileStorageService, key: string) {
  const jsonResult = yield* Effect.result(storage.getText(key));
  if (jsonResult._tag === "Failure") {
    return jsonResult.failure._tag === "MobileStorageUnavailable"
      ? ({ _tag: "Unavailable" } as const)
      : ({ _tag: "Skip" } as const);
  }
  const decoded = yield* Effect.result(decodeReleaseInfo(jsonResult.success));
  if (decoded._tag === "Failure") return { _tag: "Malformed" } as const;
  return { _tag: "Release", release: decoded.success } as const;
});

/** Lists `mobile/releases/<version>/release.json` objects and returns the highest `versionCode`. */
export const loadLatestRelease = Effect.fnUntraced(function* (
  storage: MobileStorageService,
): Effect.fn.Return<LatestReleaseLookup> {
  const keysResult = yield* Effect.result(storage.list(releasePrefix));
  if (keysResult._tag === "Failure") return { _tag: "Unavailable" };

  const releaseKeys = Arr.filter(keysResult.success, (key) => releaseInfoKeyPattern.test(key));
  if (releaseKeys.length === 0) return { _tag: "Empty" };

  const releases: Array<ReleaseInfo> = [];
  for (const key of releaseKeys) {
    const entry = yield* readOneRelease(storage, key);
    if (entry._tag === "Unavailable" || entry._tag === "Malformed") return entry;
    if (entry._tag === "Release") releases.push(entry.release);
  }

  const newest = latestRelease(releases);
  return newest === undefined ? { _tag: "Empty" } : { _tag: "Found", release: newest };
});
