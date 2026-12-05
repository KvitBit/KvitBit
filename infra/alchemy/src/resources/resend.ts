import type { InputProps } from "alchemy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { retain } from "alchemy/RemovalPolicy";
import { Resource } from "alchemy/Resource";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

class ResendDomainFailure extends Schema.TaggedError<
  ResendDomainFailure,
  { readonly brand: unique symbol }
>()("ResendDomainFailure", {
  message: Schema.String,
}) {}
const failure = (message: string) => ResendDomainFailure.make({ message });

interface Props {
  readonly name: string;
  readonly apiKey: Redacted.Redacted<string>;
}

const Record = Schema.Struct({
  record: Schema.String,
  name: Schema.String,
  type: Schema.String,
  value: Schema.String,
  priority: Schema.optional(Schema.Finite),
});
export type ResendDnsRecord = typeof Record.Type;
const DomainSummary = Schema.Struct({ id: Schema.String, name: Schema.String });
const Domain = Schema.Struct({ ...DomainSummary.fields, records: Schema.Array(Record) });
const Page = Schema.Struct({
  data: Schema.Array(DomainSummary),
  has_more: Schema.Boolean,
});

export type ResendDomain = Resource<"Kvitbit.ResendDomain", Props, typeof Domain.Type>;
const ResendDomain = Resource<ResendDomain>("Kvitbit.ResendDomain");
export const declareResendDomain = (id: string) => (props: InputProps<Props>) =>
  ResendDomain(id, props).pipe(retain());

const root = "https://api.resend.com/domains";

const makeApi = Effect.fn(function* (key: Props["apiKey"]) {
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);
  return <S extends Schema.Decoder<unknown>>(request: Request.HttpClientRequest, schema: S) =>
    Effect.scoped(
      Effect.gen(function* () {
        const response = yield* client
          .execute(request.pipe(Request.bearerToken(Redacted.value(key))))
          .pipe(Effect.mapError(() => failure("Resend domains request returned no answer")));
        if (response.status < 200 || response.status >= 300) {
          return yield* failure(`Resend domains request returned ${response.status}`);
        }
        return yield* response.json.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(schema)),
          Effect.mapError(() => failure("Invalid Resend domains response")),
        );
      }),
    ).pipe(
      Effect.timeoutOrElse({
        duration: "15 seconds",
        orElse: () => Effect.fail(failure("Resend domains request timed out")),
      }),
    );
});

const findDomain = Effect.fn(function* (
  api: Effect.Success<ReturnType<typeof makeApi>>,
  name: string,
) {
  const seen = new Set<string>();
  let url = `${root}?limit=100`;
  for (;;) {
    const page = yield* api(Request.get(url), Page);
    const match = Option.getOrUndefined(
      Arr.findFirst(page.data, (item) => Str.toLowerCase(item.name) === Str.toLowerCase(name)),
    );
    if (match !== undefined || !page.has_more) return match;
    const cursor = page.data.at(-1)?.id;
    if (cursor === undefined || cursor === "" || seen.has(cursor)) {
      return yield* failure("Resend domains pagination did not advance");
    }
    seen.add(cursor);
    url = `${root}?limit=100&after=${encodeURIComponent(cursor)}`;
  }
});

export const ResendDomainProvider = Provider.succeed(ResendDomain, {
  stables: ["id", "name"],
  diff: ({ olds, news }) => {
    if (
      isResolved(news) &&
      olds !== undefined &&
      Str.toLowerCase(olds.name) !== Str.toLowerCase(news.name)
    ) {
      return Effect.succeed({ action: "replace" as const, deleteFirst: false });
    }
    return Effect.void;
  },
  read: Effect.fn(function* ({ olds }) {
    if (olds === undefined) return;
    const api = yield* makeApi(olds.apiKey);
    const domain = yield* findDomain(api, olds.name);
    if (domain !== undefined)
      return yield* api(Request.get(`${root}/${encodeURIComponent(domain.id)}`), Domain);
  }),
  reconcile: Effect.fn(function* ({ news }) {
    const api = yield* makeApi(news.apiKey);
    const domain = yield* findDomain(api, news.name);
    if (domain !== undefined)
      return yield* api(Request.get(`${root}/${encodeURIComponent(domain.id)}`), Domain);
    return yield* api(Request.post(root).pipe(Request.bodyJsonUnsafe({ name: news.name })), Domain);
  }),
  // Sending domains may have been adopted from a shared account.
  delete: () => Effect.void,
});
