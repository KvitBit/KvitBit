import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

export class ReleaseError extends Schema.TaggedError<
  ReleaseError,
  { readonly brand: unique symbol }
>()("ReleaseError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Unknown),
}) {}

const SourceCommit = Schema.String.check(Schema.isPattern(/^[a-f0-9]{40}$/));

export const ReleaseManifest = Schema.Struct({
  releaseId: Schema.NonEmptyString,
  imageDigest: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  sourceSha: SourceCommit.pipe(Schema.optionalKey),
  // Store release settings only. Credentials and generated connection strings stay in Secret Manager.
  inputs: Schema.Record(Schema.String, Schema.String),
});
export type ReleaseManifest = typeof ReleaseManifest.Type;
export const sameReleaseManifest: {
  (other: ReleaseManifest): (manifest: ReleaseManifest) => boolean;
  (manifest: ReleaseManifest, other: ReleaseManifest): boolean;
} = Fn.dual(2, Schema.toEquivalence(ReleaseManifest));

const LedgerCommonFields = {
  lkgManifest: ReleaseManifest,
  history: Schema.Array(ReleaseManifest),
  operationId: Schema.NonEmptyString.pipe(Schema.optionalKey),
  attemptedReleases: Schema.Array(ReleaseManifest).pipe(Schema.optionalKey),
  rollbackExclusions: Schema.Array(Schema.NonEmptyString).pipe(Schema.optionalKey),
  minRollbackSourceSha: SourceCommit.pipe(Schema.optionalKey),
  promotedAt: Schema.Record(Schema.String, Schema.Finite).pipe(Schema.optionalKey),
};

export const IdleLedgerState = Schema.Struct({
  phase: Schema.Literal("idle"),
  candidateManifest: Schema.Null,
  ...LedgerCommonFields,
});

export const RollingOutLedgerState = Schema.Struct({
  phase: Schema.Literal("rolling_out"),
  candidateManifest: ReleaseManifest,
  ...LedgerCommonFields,
});

export const PromotedLedgerState = Schema.Struct({
  phase: Schema.Literal("promoted"),
  candidateManifest: ReleaseManifest,
  ...LedgerCommonFields,
});

export const RollingBackLedgerState = Schema.Struct({
  phase: Schema.Literal("rolling_back"),
  candidateManifest: ReleaseManifest,
  ...LedgerCommonFields,
});

export const AdoptingLedgerState = Schema.Struct({
  phase: Schema.Literal("adopting"),
  candidateManifest: ReleaseManifest,
  ...LedgerCommonFields,
});
type AdoptingLedgerState = typeof AdoptingLedgerState.Type;

// Legacy in-flight adoption ledgers persisted `{ phase: "rolling_back", adopting: true }`.
// Decode them into `adopting` and always encode as `adopting`.
const LegacyAdoptingLedgerState = Schema.Struct({
  phase: Schema.Literal("rolling_back"),
  adopting: Schema.Literal(true),
  candidateManifest: ReleaseManifest,
  ...LedgerCommonFields,
}).pipe(
  Schema.decodeTo(
    AdoptingLedgerState,
    SchemaTransformation.transform({
      decode: ({ adopting: _adopting, phase: _phase, ...rest }): AdoptingLedgerState => ({
        phase: "adopting",
        ...rest,
      }),
      encode: ({ phase: _phase, ...rest }) => ({
        phase: "rolling_back" as const,
        adopting: true as const,
        ...rest,
      }),
    }),
  ),
);

/**
 * Discriminated union for release ledger state:
 * - `idle`: steady state (`candidateManifest: null`)
 * - `rolling_out` / `promoted` / `rolling_back`: active transitions with non-null `candidateManifest`
 * - `adopting`: explicit initial adoption state (decodes legacy `rolling_back` + `adopting: true`)
 */
export const LedgerState = Schema.Union([
  IdleLedgerState,
  RollingOutLedgerState,
  PromotedLedgerState,
  AdoptingLedgerState,
  LegacyAdoptingLedgerState,
  RollingBackLedgerState,
]);
export type LedgerState = typeof LedgerState.Type;
export type ReleaseLedger = LedgerState & { readonly generation: string };

export interface ReleaseLedgerPort {
  readonly read: Effect.Effect<ReleaseLedger, ReleaseError>;
  readonly write: (
    generation: string,
    state: LedgerState,
  ) => Effect.Effect<ReleaseLedger, ReleaseError>;
}

export interface GcsLedgerOptions {
  readonly bucket: string;
  readonly object: string;
  readonly accessToken: Effect.Effect<string, ReleaseError>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

const ObjectMetadata = Schema.Struct({ generation: Schema.NonEmptyString });

const decodeError = Effect.mapError((cause) =>
  ReleaseError.make({ message: "Invalid release ledger data", cause }),
);

export function makeGcsLedger(options: GcsLedgerOptions): ReleaseLedgerPort {
  const bucket = encodeURIComponent(options.bucket);
  const object = encodeURIComponent(options.object);
  const storage = "https://storage.googleapis.com";
  const metadataUrl = `${storage}/storage/v1/b/${bucket}/o/${object}`;
  const request = Effect.fn(function* (url: string, init?: RequestInit) {
    const token = yield* options.accessToken;
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        (options.fetch ?? globalThis.fetch)(url, {
          ...init,
          headers,
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        }),
      catch: (cause) => ReleaseError.make({ message: "GCS release ledger request failed", cause }),
    });
    if (!response.ok) {
      return yield* ReleaseError.make({
        message: `GCS release ledger request returned ${response.status}`,
      });
    }
    return yield* Effect.tryPromise({
      try: (): Promise<unknown> => response.json(),
      catch: (cause) =>
        ReleaseError.make({ message: "GCS release ledger returned invalid JSON", cause }),
    });
  });
  return {
    read: Effect.gen(function* () {
      const metadata = yield* request(metadataUrl);
      const { generation } =
        yield* Schema.decodeUnknownEffect(ObjectMetadata)(metadata).pipe(decodeError);
      const url = new URL(metadataUrl);
      url.searchParams.set("alt", "media");
      url.searchParams.set("ifGenerationMatch", generation);
      const payload = yield* request(url.toString());
      const state = yield* Schema.decodeUnknownEffect(LedgerState)(payload).pipe(decodeError);
      return { ...state, generation };
    }),
    write: Effect.fn(function* (generation, state) {
      const url = new URL(`${storage}/upload/storage/v1/b/${bucket}/o`);
      url.searchParams.set("uploadType", "media");
      url.searchParams.set("name", options.object);
      url.searchParams.set("ifGenerationMatch", generation);
      const body = yield* Schema.encodeEffect(Schema.fromJsonString(LedgerState))(state).pipe(
        decodeError,
      );
      const metadata = yield* request(url.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      const written = yield* Schema.decodeUnknownEffect(ObjectMetadata)(metadata).pipe(decodeError);
      return { ...state, generation: written.generation };
    }),
  };
}
