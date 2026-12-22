import type { InputProps } from "alchemy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const Rule = Schema.Struct({
  id: Schema.String,
  ref: Schema.optionalKey(Schema.String),
});
const Ruleset = Schema.Struct({
  id: Schema.String,
  rules: Schema.Array(Rule).pipe(Schema.optionalKey),
});
const Result = Schema.Struct({ result: Ruleset });

type Phase = "http_ratelimit" | "http_request_cache_settings";

interface Props {
  readonly zoneId: string;
  readonly phase: Phase;
  readonly rule: {
    readonly ref: string;
    readonly description: string;
    readonly expression: string;
  } & (
    | {
        readonly action: "block";
        readonly ratelimit: {
          readonly characteristics: readonly string[];
          readonly period: number;
          readonly requests_per_period: number;
          readonly mitigation_timeout: number;
        };
      }
    | {
        readonly action: "set_cache_settings";
        readonly action_parameters: { readonly cache: boolean };
      }
  );
}

interface Attributes {
  readonly ruleId: string;
  readonly rulesetId: string;
}

class CloudflareRuleFailure extends Schema.TaggedError<
  CloudflareRuleFailure,
  { readonly brand: unique symbol }
>()("CloudflareRuleFailure", { message: Schema.String }) {}

const failure = (message: string) => CloudflareRuleFailure.make({ message });
type CloudflareRule = Resource<"Kvitbit.CloudflareRule", Props, Attributes>;
const CloudflareRule = Resource<CloudflareRule>("Kvitbit.CloudflareRule");

export const declareCloudflareRule = (id: string) => (props: InputProps<Props>) =>
  CloudflareRule(id, props);

const makeApi = Effect.fn(function* (zoneId: string) {
  const credential = yield* Config.schema(
    Schema.Redacted(Schema.NonEmptyString),
    "CLOUDFLARE_API_TOKEN",
  );
  const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);
  const base = `https://api.cloudflare.com/client/v4/zones/${zoneId}/rulesets`;
  const call = (request: Request.HttpClientRequest) =>
    Effect.scoped(
      Effect.gen(function* () {
        const response = yield* client
          .execute(request.pipe(Request.bearerToken(Redacted.value(credential))))
          .pipe(
            Effect.mapError((error) =>
              failure(`Cloudflare ruleset API did not respond: ${error.message}`),
            ),
          );
        if (response.status === 404) return;
        if (response.status < 200 || response.status >= 300) {
          return yield* failure(`Cloudflare ruleset API returned HTTP ${response.status}`);
        }
        if (request.method === "DELETE") return;
        const decoded = yield* response.json.pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Result)),
          Effect.mapError((error) =>
            failure(`Invalid Cloudflare ruleset response: ${error.message}`),
          ),
        );
        return decoded.result;
      }),
    ).pipe(
      Effect.timeoutOrElse({
        duration: "30 seconds",
        orElse: () => Effect.fail(failure("Cloudflare ruleset API timed out")),
      }),
    );
  return { base, call };
});

const ruleId = (ruleset: typeof Ruleset.Type | undefined, ref: string) =>
  Arr.findFirst(ruleset?.rules ?? [], (rule) => rule.ref === ref).pipe(
    Option.map((rule) => rule.id),
    Option.getOrUndefined,
  );

const readPhase = (api: Effect.Success<ReturnType<typeof makeApi>>, phase: Phase) =>
  api.call(Request.get(`${api.base}/phases/${phase}/entrypoint`));

export const CloudflareRuleProvider = Provider.succeed(CloudflareRule, {
  diff: ({ olds, news }) => {
    if (!isResolved(news)) return Effect.void;
    if (
      olds.zoneId !== news.zoneId ||
      olds.phase !== news.phase ||
      olds.rule.ref !== news.rule.ref
    ) {
      return Effect.succeed({ action: "replace" as const });
    }
    return Effect.succeed(
      deepEqual(olds.rule, news.rule) ? undefined : { action: "update" as const },
    );
  },
  read: Effect.fn(function* ({ olds }) {
    const api = yield* makeApi(olds.zoneId);
    const ruleset = yield* readPhase(api, olds.phase);
    const id = ruleId(ruleset, olds.rule.ref);
    return ruleset !== undefined && id !== undefined
      ? { rulesetId: ruleset.id, ruleId: id }
      : undefined;
  }),
  reconcile: ({ news }) => reconcileRule(news),
  delete: Effect.fn(function* ({ olds, output }) {
    const api = yield* makeApi(olds.zoneId);
    yield* api.call(Request.delete(`${api.base}/${output.rulesetId}/rules/${output.ruleId}`));
  }),
});

const writeRuleRequest = (base: string, props: Props, ruleset: typeof Ruleset.Type | undefined) => {
  if (ruleset === undefined) {
    return Request.post(base).pipe(
      Request.bodyJsonUnsafe({
        name: props.phase,
        kind: "zone",
        phase: props.phase,
        rules: [props.rule],
      }),
    );
  }
  const id = ruleId(ruleset, props.rule.ref);
  const rulesUrl = `${base}/${ruleset.id}/rules`;
  const request = id === undefined ? Request.post(rulesUrl) : Request.patch(`${rulesUrl}/${id}`);
  return request.pipe(Request.bodyJsonUnsafe(props.rule));
};

const reconcileRule = Effect.fn(function* (news: Props) {
  const api = yield* makeApi(news.zoneId);
  const ruleset = yield* readPhase(api, news.phase);
  const updated = yield* api.call(writeRuleRequest(api.base, news, ruleset));
  const updatedId = ruleId(updated, news.rule.ref);
  if (updated === undefined || updatedId === undefined) {
    return yield* failure("Cloudflare did not return the deployed rule");
  }
  return { rulesetId: updated.id, ruleId: updatedId };
});
