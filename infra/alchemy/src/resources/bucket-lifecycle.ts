import type { InputProps } from "alchemy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Request from "effect/http/HttpClientRequest";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { makeGoogleApi } from "../google-api";

class BucketLifecycleFailure extends Schema.TaggedError<
  BucketLifecycleFailure,
  { readonly brand: unique symbol }
>()("BucketLifecycleFailure", { message: Schema.String }) {}
const failure = (message: string) => BucketLifecycleFailure.make({ message });

interface Props {
  readonly bucketName: string;
  readonly lifecycleJson: string;
}

export type BucketLifecycle = Resource<"Kvitbit.BucketLifecycle", Props, Props>;
const BucketLifecycle = Resource<BucketLifecycle>("Kvitbit.BucketLifecycle");
export const declareBucketLifecycle = (id: string) => (props: InputProps<Props>) =>
  BucketLifecycle(id, props);

const Lifecycle = Schema.Struct({
  rule: Schema.Array(
    Schema.Struct({
      action: Schema.Record(Schema.String, Schema.Unknown),
      condition: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
});
const Bucket = Schema.Struct({ lifecycle: Schema.optional(Lifecycle) });
const decodeLifecycle = Schema.decodeUnknownEffect(Schema.fromJsonString(Lifecycle));

const encodeLifecycle = Schema.encodeResult(Schema.fromJsonString(Lifecycle));
const sortFields = (fields: (typeof Lifecycle.Type)["rule"][number]["action"]) =>
  Rec.fromEntries(
    Rec.toEntries(fields).sort(([first], [second]) => Str.localeCompare(second)(first)),
  );

const canonical = (lifecycle: typeof Lifecycle.Type) =>
  Result.getOrThrow(
    encodeLifecycle({
      rule: Arr.map(lifecycle.rule, ({ action, condition }) => ({
        action: sortFields(action),
        condition: sortFields(condition),
      })),
    }),
  );

const sync = Effect.fn(function* (bucketName: string, desired?: typeof Lifecycle.Type) {
  const api = yield* makeGoogleApi();
  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucketName)}`;
  const call = (request: Request.HttpClientRequest) =>
    api.call({
      request,
      policy: { attemptTimeout: "15 seconds", backoff: "250 millis", retries: 2 },
      noAnswer: () => failure("GCS lifecycle request returned no answer"),
      transientStatus: (status) => failure(`GCS lifecycle request returned ${status}`),
      credentialsUnavailable: () => failure("GCS lifecycle credentials unavailable"),
      handle: (response) => {
        if (response.status === 404) return Effect.undefined;
        if (response.status === 200) {
          return response.json.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Bucket)),
            Effect.mapError((error) => failure(`Invalid GCS lifecycle response: ${error.message}`)),
          );
        }
        return Effect.fail(failure(`GCS lifecycle request returned ${response.status}`));
      },
    });
  const bucket = yield* call(Request.get(url));
  if (bucket === undefined) return;
  const live = canonical(bucket.lifecycle ?? { rule: [] });
  if (desired === undefined || live === canonical(desired)) {
    return { bucketName, lifecycleJson: live };
  }
  const patched = yield* call(
    Request.patch(url).pipe(Request.bodyJsonUnsafe({ lifecycle: desired })),
  );
  return patched === undefined
    ? undefined
    : { bucketName, lifecycleJson: canonical(patched.lifecycle ?? { rule: [] }) };
});

export const BucketLifecycleProvider = Provider.succeed(BucketLifecycle, {
  stables: ["bucketName"],
  diff: Effect.fn(function* ({ olds, news, output }) {
    if (!isResolved(news)) return;
    if (olds !== undefined && olds.bucketName !== news.bucketName) {
      return { action: "replace" as const, deleteFirst: false };
    }
    const desired = yield* decodeLifecycle(news.lifecycleJson);
    if (output !== undefined && output.lifecycleJson !== canonical(desired)) {
      return { action: "update" as const };
    }
  }),
  read: Effect.fn(function* ({ olds, output }) {
    const bucketName = output?.bucketName ?? olds?.bucketName;
    return bucketName === undefined ? undefined : yield* sync(bucketName);
  }),
  reconcile: Effect.fn(function* ({ news }) {
    const desired = yield* decodeLifecycle(news.lifecycleJson);
    const result = yield* sync(news.bucketName, desired);
    if (result === undefined || result.lifecycleJson !== canonical(desired)) {
      return yield* failure("GCS bucket lifecycle did not converge");
    }
    return result;
  }),
  delete: ({ output }) => Effect.asVoid(sync(output.bucketName, { rule: [] })),
});
