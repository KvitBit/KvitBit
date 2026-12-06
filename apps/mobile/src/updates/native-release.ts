import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";

const LatestNativeRelease = Schema.Struct({
  version: Schema.String,
  versionCode: Schema.Int,
  apkUrl: Schema.String,
  apkSha256: Schema.String,
  sizeBytes: Schema.Int,
  obtainiumUrl: Schema.optional(Schema.String),
  minSupportedVersionCode: Schema.optional(Schema.Int),
  minSupportedJsApiVersion: Schema.optional(Schema.Int),
});

export type NativeUpdateOffer = typeof LatestNativeRelease.Type;

const versionCodePattern = /^\d+$/;

export const readVersionCode = (buildVersion: string | null): number | undefined =>
  buildVersion !== null && versionCodePattern.test(buildVersion) ? Number(buildVersion) : undefined;

const nativeUpdateOffer = (
  installedBuildVersion: string | null,
  release: NativeUpdateOffer,
): NativeUpdateOffer | undefined => {
  const installed = readVersionCode(installedBuildVersion);
  return installed !== undefined && release.versionCode > installed ? release : undefined;
};

/**
 * What the latest published APK means for this install: a newer version to
 * offer, nothing newer (including no release yet), or `unknown` when the
 * lookup failed or the installed build number can't be read.
 */
export type NativeReleaseCheck =
  | { readonly kind: "newer"; readonly offer: NativeUpdateOffer }
  | { readonly kind: "current"; readonly release?: NativeUpdateOffer }
  | { readonly kind: "unknown" };

const current: NativeReleaseCheck = { kind: "current" };
const unknown: NativeReleaseCheck = { kind: "unknown" };
const newer = (offer: NativeUpdateOffer): NativeReleaseCheck => ({ kind: "newer", offer });

/**
 * Looks up `GET /api/mobile/releases/latest` and compares it with the installed
 * Android `versionCode`. A 404 means no release yet. A failed lookup, an
 * unreachable server, or an unexpected body only make the answer `unknown`.
 */
export const checkNativeRelease = ({
  installedBuildVersion,
  latestReleaseUrl,
}: {
  readonly installedBuildVersion: string | null;
  readonly latestReleaseUrl: string;
}): Effect.Effect<NativeReleaseCheck, never, HttpClient.HttpClient> =>
  readVersionCode(installedBuildVersion) === undefined
    ? Effect.succeed(unknown)
    : Effect.gen(function* () {
        const response = yield* HttpClient.get(latestReleaseUrl);
        if (response.status === 404) return current;
        const release = yield* HttpClientResponse.filterStatusOk(response).pipe(
          Effect.flatMap(HttpClientResponse.schemaBodyJson(LatestNativeRelease)),
        );
        const offer = nativeUpdateOffer(installedBuildVersion, release);
        return offer === undefined ? { kind: "current" as const, release } : newer(offer);
      }).pipe(
        Effect.timeout("15 seconds"),
        Effect.catch((error) =>
          Effect.logDebug("Native release lookup failed", error).pipe(Effect.as(unknown)),
        ),
      );

/**
 * The native offer after a check: a newer release replaces it, a check that
 * found nothing newer withdraws it, and an unknown answer keeps it.
 */
export const nextNativeUpdate: {
  (
    check: NativeReleaseCheck,
  ): (previous: NativeUpdateOffer | undefined) => NativeUpdateOffer | undefined;
  (
    previous: NativeUpdateOffer | undefined,
    check: NativeReleaseCheck,
  ): NativeUpdateOffer | undefined;
} = Fn.dual(
  2,
  (
    previous: NativeUpdateOffer | undefined,
    check: NativeReleaseCheck,
  ): NativeUpdateOffer | undefined => {
    switch (check.kind) {
      case "newer":
        return check.offer;
      case "current":
        return undefined;
      case "unknown":
        return previous;
    }
  },
);
