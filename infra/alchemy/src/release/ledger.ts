import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schema from "effect/Schema";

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

const LedgerState = Schema.Struct({
  phase: Schema.Literals(["idle", "rolling_out", "promoted", "rolling_back"]),
  lkgManifest: ReleaseManifest,
  candidateManifest: Schema.NullOr(ReleaseManifest),
  history: Schema.Array(ReleaseManifest),
  operationId: Schema.NonEmptyString.pipe(Schema.optionalKey),
  adopting: Schema.Boolean.pipe(Schema.optionalKey),
  attemptedReleases: Schema.Array(ReleaseManifest).pipe(Schema.optionalKey),
  rollbackExclusions: Schema.Array(Schema.NonEmptyString).pipe(Schema.optionalKey),
  minRollbackSourceSha: SourceCommit.pipe(Schema.optionalKey),
  promotedAt: Schema.Record(Schema.String, Schema.Finite).pipe(Schema.optionalKey),
});
export type LedgerState = typeof LedgerState.Type;
export type ReleaseLedger = LedgerState & { readonly generation: string };

// The original adoption seed recorded the same serving manifest twice without an operation ID.
export const isAdoptionRecovery = (ledger: ReleaseLedger): boolean =>
  ledger.phase === "rolling_back" &&
  (ledger.adopting === true ||
    (ledger.adopting === undefined &&
      ledger.operationId === undefined &&
      ledger.attemptedReleases === undefined &&
      ledger.history.length === 0 &&
      ledger.candidateManifest !== null &&
      sameReleaseManifest(ledger.lkgManifest, ledger.candidateManifest)));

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
}

const ObjectMetadata = Schema.Struct({ generation: Schema.NonEmptyString });

const decodeError = Effect.mapError((cause) =>
  ReleaseError.make({ message: "Invalid release ledger data", cause }),
);

export const makeGcsLedger = Effect.fn(function* (
  options: GcsLedgerOptions,
): Effect.fn.Return<ReleaseLedgerPort, never, HttpClient.HttpClient> {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.timeout("30 seconds"));
  const bucket = encodeURIComponent(options.bucket);
  const object = encodeURIComponent(options.object);
  const storage = "https://storage.googleapis.com";
  const metadataUrl = `${storage}/storage/v1/b/${bucket}/o/${object}`;
  const send = Effect.fn(function* (req: HttpClientRequest.HttpClientRequest) {
    const token = yield* options.accessToken;
    const response = yield* client.execute(req.pipe(HttpClientRequest.bearerToken(token))).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.mapError((cause) =>
        ReleaseError.make({ message: "GCS release ledger request failed", cause }),
      ),
    );
    if (response.status < 200 || response.status >= 300) {
      return yield* ReleaseError.make({
        message: `GCS release ledger request returned ${response.status}`,
      });
    }
    return yield* response.json.pipe(
      Effect.mapError((cause) =>
        ReleaseError.make({ message: "GCS release ledger returned invalid JSON", cause }),
      ),
    );
  });
  return {
    read: Effect.gen(function* () {
      const metadata = yield* send(HttpClientRequest.get(metadataUrl));
      const { generation } =
        yield* Schema.decodeUnknownEffect(ObjectMetadata)(metadata).pipe(decodeError);
      const payload = yield* send(
        HttpClientRequest.get(metadataUrl).pipe(
          HttpClientRequest.setUrlParam("alt", "media"),
          HttpClientRequest.setUrlParam("ifGenerationMatch", generation),
        ),
      );
      const state = yield* Schema.decodeUnknownEffect(LedgerState)(payload).pipe(decodeError);
      return { ...state, generation };
    }),
    write: Effect.fn(function* (generation, state) {
      const body = yield* Schema.encodeEffect(Schema.fromJsonString(LedgerState))(state).pipe(
        decodeError,
      );
      const metadata = yield* send(
        HttpClientRequest.post(`${storage}/upload/storage/v1/b/${bucket}/o`).pipe(
          HttpClientRequest.setUrlParam("uploadType", "media"),
          HttpClientRequest.setUrlParam("name", options.object),
          HttpClientRequest.setUrlParam("ifGenerationMatch", generation),
          HttpClientRequest.bodyText(body, "application/json"),
        ),
      );
      const written = yield* Schema.decodeUnknownEffect(ObjectMetadata)(metadata).pipe(decodeError);
      return { ...state, generation: written.generation };
    }),
  };
});
