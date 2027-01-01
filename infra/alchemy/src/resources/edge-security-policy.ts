import type { InputProps } from "alchemy";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import {
  computeRoot,
  EdgeComputeResourceNotConverged,
  EdgeComputeResourceUnowned,
  isAdmitted,
  isAmbiguousFailure,
  isOwnedDescription,
  makeEdgeComputeApi,
  ownedDescription,
  parseOwnedDescription,
  requireAdmittedTarget,
  requirePresent,
} from "./edge-compute-api";
import { resolvedStringProp } from "./provider-inputs";

/** @public One Cloud Armor rule, with only the fields the Kvitbit edge sets. */
export interface EdgeSecurityPolicyRule {
  readonly priority: number;
  readonly action: string;
  readonly description: string;
  /** Sent on every write, so a rule leaves preview when this turns false. */
  readonly preview: boolean;
  readonly match:
    | { readonly expr: { readonly expression: string } }
    | {
        readonly versionedExpr: "SRC_IPS_V1";
        readonly config: { readonly srcIpRanges: ReadonlyArray<string> };
      };
  readonly rateLimitOptions?: {
    readonly conformAction: string;
    readonly exceedAction: string;
    readonly enforceOnKey: string;
    readonly rateLimitThreshold: {
      readonly count: number;
      readonly intervalSec: number;
    };
  };
}

export interface EdgeSecurityPolicyProps {
  /** Project of the policy; identity, so a change replaces it. */
  readonly project: string;
  /** Policy name; identity, so a change replaces it. */
  readonly name: string;
  readonly description?: string;
  /** Immutable in Compute, so a change replaces the policy. */
  readonly type: "CLOUD_ARMOR";
  /** Every rule of the policy, the default rule at 2147483647 included. */
  readonly rules: ReadonlyArray<EdgeSecurityPolicyRule>;
}

/** @public Live attributes returned by the edge security policy provider. */
export interface EdgeSecurityPolicyAttributes {
  readonly project: string;
  readonly name: string;
  readonly id: string;
  readonly selfLink: string;
  readonly creationTimestamp: string;
  readonly type: string;
  /** The description with the Alchemy ownership marker stripped. */
  readonly description: string | undefined;
  /** Live rules by priority, in the compared form. */
  readonly rules: ReadonlyArray<string>;
}

/**
 * The Kvitbit edge's Cloud Armor policy. The native beta.87
 * `GCP.Compute.SecurityPolicy` drops `preview: false` from rule writes, so
 * a WAF rule could never leave preview; this resource alone owns the
 * policy and all its rules.
 */
export type EdgeSecurityPolicy = Resource<
  "Kvitbit.EdgeSecurityPolicy",
  EdgeSecurityPolicyProps,
  EdgeSecurityPolicyAttributes
>;
const EdgeSecurityPolicy = Resource<EdgeSecurityPolicy>("Kvitbit.EdgeSecurityPolicy");

export const declareEdgeSecurityPolicy =
  (id: string) => (props: InputProps<EdgeSecurityPolicyProps>) =>
    EdgeSecurityPolicy(id, props);

/** Rule sync passes; a pass ends early only on a lost answer. */
const ruleSyncPasses = 3;

/** The rule Compute keeps at the lowest priority; it can only be patched. */
const defaultRulePriority = 2147483647;

const LiveRule = Schema.Struct({
  priority: Schema.optional(Schema.Finite),
  action: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  preview: Schema.optional(Schema.Boolean),
  match: Schema.optional(
    Schema.Struct({
      expr: Schema.optional(Schema.Struct({ expression: Schema.optional(Schema.String) })),
      versionedExpr: Schema.optional(Schema.String),
      config: Schema.optional(
        Schema.Struct({
          srcIpRanges: Schema.String.pipe(Schema.Array, Schema.optional),
        }),
      ),
    }),
  ),
  /** Never declared by the edge; any live exclusion is drift. */
  preconfiguredWafConfig: Schema.optional(
    Schema.Struct({
      exclusions: Schema.Unknown.pipe(Schema.Array, Schema.optional),
    }),
  ),
  rateLimitOptions: Schema.optional(
    Schema.Struct({
      conformAction: Schema.optional(Schema.String),
      exceedAction: Schema.optional(Schema.String),
      enforceOnKey: Schema.optional(Schema.String),
      rateLimitThreshold: Schema.optional(
        Schema.Struct({
          count: Schema.optional(Schema.Finite),
          intervalSec: Schema.optional(Schema.Finite),
        }),
      ),
    }),
  ),
});
type LiveRule = typeof LiveRule.Type;

const LiveSecurityPolicy = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  selfLink: Schema.optional(Schema.String),
  creationTimestamp: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  fingerprint: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  rules: LiveRule.pipe(Schema.Array, Schema.optional),
});
type LiveSecurityPolicy = typeof LiveSecurityPolicy.Type;
/**
 * A rule in a form both sides share: absent booleans are false, absent
 * strings empty, so a live rule equals its declaration exactly when every
 * field the edge sets matches.
 */
const encodeRule = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));

const comparedRule = (rule: LiveRule) => {
  const match = rule.match;
  const limit = rule.rateLimitOptions;
  const parts = {
    priority: rule.priority,
    action: rule.action ?? "",
    description: rule.description ?? "",
    preview: rule.preview === true,
    expression: match?.expr?.expression ?? "",
    versionedExpr: match?.versionedExpr ?? "",
    srcIpRanges: Arr.sort(match?.config?.srcIpRanges ?? [], Order.String),
    wafExclusions: rule.preconfiguredWafConfig?.exclusions ?? [],
    rateLimit:
      limit === undefined
        ? null
        : {
            conformAction: limit.conformAction ?? "",
            exceedAction: limit.exceedAction ?? "",
            enforceOnKey: limit.enforceOnKey ?? "",
            count: limit.rateLimitThreshold?.count ?? 0,
            intervalSec: limit.rateLimitThreshold?.intervalSec ?? 0,
          },
  };
  return Result.getOrThrow(encodeRule(parts));
};

const toAttributes = (project: string, live: LiveSecurityPolicy): EdgeSecurityPolicyAttributes => ({
  project,
  name: live.name ?? "",
  id: live.id ?? "",
  selfLink: live.selfLink ?? "",
  creationTimestamp: live.creationTimestamp ?? "",
  type: live.type ?? "",
  description: parseOwnedDescription(live.description).description,
  rules: Arr.map(
    [...(live.rules ?? [])].sort((left, right) => (left.priority ?? 0) - (right.priority ?? 0)),
    comparedRule,
  ),
});

/** The rule changes that bring the live rules to the declared ones. */
const ruleChanges = (
  desired: ReadonlyArray<EdgeSecurityPolicyRule>,
  live: ReadonlyArray<LiveRule>,
) => {
  const liveByPriority = new Map(Arr.map(live, (rule) => [rule.priority, rule]));
  const desiredPriorities = new Set(Arr.map(desired, (rule) => rule.priority));
  return {
    add: Arr.filter(desired, (rule) => !liveByPriority.has(rule.priority)),
    patch: Arr.filter(desired, (rule) => {
      const current = liveByPriority.get(rule.priority);
      return current !== undefined && comparedRule(current) !== comparedRule(rule);
    }),
    remove: Arr.flatMap(live, (rule) =>
      rule.priority === undefined ||
      rule.priority === defaultRulePriority ||
      desiredPriorities.has(rule.priority)
        ? []
        : [rule.priority],
    ),
  };
};

const policyDrift = (
  props: EdgeSecurityPolicyProps,
  description: string,
  live: LiveSecurityPolicy,
) => {
  const changes = ruleChanges(props.rules, live.rules ?? []);
  return [
    ...((live.description ?? "") === description ? [] : ["description"]),
    ...Arr.map(changes.add, (rule) => `rule ${rule.priority} missing`),
    ...Arr.map(changes.patch, (rule) => `rule ${rule.priority} differs`),
    ...Arr.map(changes.remove, (priority) => `rule ${priority} undeclared`),
  ];
};

/**
 * The rule as written: `preview` is always sent, false included. A live
 * rule with WAF exclusions the edge never declares gets them cleared.
 */
const ruleBody = (rule: EdgeSecurityPolicyRule, live?: LiveRule) => {
  const written = {
    priority: rule.priority,
    action: rule.action,
    description: rule.description,
    preview: rule.preview,
    match: rule.match,
  };
  const limited =
    rule.rateLimitOptions === undefined
      ? written
      : { ...written, rateLimitOptions: rule.rateLimitOptions };
  return (live?.preconfiguredWafConfig?.exclusions?.length ?? 0) > 0
    ? { ...limited, preconfiguredWafConfig: { exclusions: [] } }
    : limited;
};

const policiesUrl = (project: string) =>
  `${computeRoot}/projects/${project}/global/securityPolicies`;

type SecurityPolicyHookInput<Hook extends "diff" | "read" | "reconcile" | "delete"> = Parameters<
  NonNullable<Provider.ProviderService<EdgeSecurityPolicy>[Hook]>
>[0];

const diffSecurityPolicy = Effect.fn(function* ({
  news,
  olds,
  output,
}: SecurityPolicyHookInput<"diff">) {
  const previous = olds ?? output;
  if (previous === undefined) {
    return;
  }
  // Identity fields are plain strings; an unresolved one cannot differ yet.
  const changed = (key: "project" | "name" | "type") =>
    Option.exists(resolvedStringProp(key)(news), (next) => next !== previous[key]);
  if (changed("project") || changed("name")) {
    return { action: "replace" as const, deleteFirst: false };
  }
  if (changed("type")) {
    return { action: "replace" as const, deleteFirst: true };
  }
});

const readSecurityPolicy = Effect.fn(function* ({
  id,
  olds,
  output,
  previous,
}: SecurityPolicyHookInput<"read">) {
  const api = yield* makeEdgeComputeApi();
  const project = output?.project ?? olds.project;
  const name = output?.name ?? olds.name;
  const live = yield* api.get(
    `Security policy ${name}`,
    `${policiesUrl(project)}/${name}`,
    LiveSecurityPolicy,
  );
  if (live === undefined) {
    return;
  }
  const attributes = toAttributes(project, live);
  const owned =
    (yield* isOwnedDescription({ id, description: live.description })) ||
    (previous !== undefined && previous.selfLink === live.selfLink);
  return owned ? attributes : Unowned(attributes);
});

interface SecurityPolicyRequest {
  readonly api: Effect.Success<ReturnType<typeof makeEdgeComputeApi>>;
  readonly resource: string;
  readonly url: string;
  readonly project: string;
}

const requireLiveSecurityPolicy = (
  { api, resource, url }: SecurityPolicyRequest,
  operation: string,
  admittedId?: string,
) =>
  api.get(resource, url, LiveSecurityPolicy).pipe(
    Effect.flatMap((candidate) => requirePresent({ resource, operation, live: candidate })),
    Effect.filterOrFail(
      (candidate) => admittedId === undefined || candidate.id === admittedId,
      () => EdgeComputeResourceUnowned.make({ resource }),
    ),
  );

const admitSecurityPolicy = Effect.fnUntraced(function* (
  context: SecurityPolicyRequest,
  id: string,
  previousId: string | undefined,
  news: EdgeSecurityPolicyProps,
  description: string,
) {
  const { api, resource, url, project } = context;
  let live = yield* api.get(resource, url, LiveSecurityPolicy);
  let admittedId = previousId;
  if (live === undefined) {
    const body = {
      name: news.name,
      description,
      type: news.type,
      rules: Arr.map(news.rules, (rule) => ruleBody(rule)),
    };
    const inserted = yield* api.insert(resource, policiesUrl(project), body);
    // If the insert gives no target ID, admission requires the ownership marker.
    admittedId =
      inserted === "conflict"
        ? undefined
        : (yield* api.settle(resource, project, inserted)).targetId;
    live = yield* requireLiveSecurityPolicy(context, "insert");
  }
  if (!(yield* isAdmitted({ id, admittedId, live }))) {
    return yield* EdgeComputeResourceUnowned.make({ resource });
  }
  return live;
});

const securityPolicyUpdates = (context: SecurityPolicyRequest, admittedId: string | undefined) => {
  const { api, resource, project } = context;
  const read = (operation: string) => requireLiveSecurityPolicy(context, operation, admittedId);
  // Check the policy ID before each mutation, then verify which object it changed.
  const writeWith =
    (mutate: typeof api.mutate) =>
    (operation: string, request: HttpClientRequest.HttpClientRequest) =>
      read(operation).pipe(
        Effect.andThen(mutate(resource, operation, request)),
        Effect.flatMap((pending) => api.settle(resource, project, pending)),
        Effect.flatMap((settled) => requireAdmittedTarget({ resource, admittedId, settled })),
      );
  return { read, write: writeWith(api.mutate), writeRule: writeWith(api.mutateOnce) };
};

const syncSecurityPolicyRulePass = Effect.fnUntraced(function* (
  { url }: SecurityPolicyRequest,
  { read, writeRule }: ReturnType<typeof securityPolicyUpdates>,
  rules: ReadonlyArray<EdgeSecurityPolicyRule>,
) {
  const current = yield* read("rules");
  const changes = ruleChanges(rules, current.rules ?? []);
  for (const rule of changes.add) {
    yield* writeRule(
      "addRule",
      HttpClientRequest.post(`${url}/addRule`).pipe(
        HttpClientRequest.bodyJsonUnsafe(ruleBody(rule)),
      ),
    );
  }
  for (const rule of changes.patch) {
    yield* writeRule(
      "patchRule",
      HttpClientRequest.post(`${url}/patchRule`).pipe(
        HttpClientRequest.setUrlParam("priority", String(rule.priority)),
        HttpClientRequest.bodyJsonUnsafe(
          ruleBody(
            rule,
            Option.getOrUndefined(
              Arr.findFirst(
                current.rules ?? [],
                (candidate) => candidate.priority === rule.priority,
              ),
            ),
          ),
        ),
      ),
    );
  }
  for (const priority of changes.remove) {
    yield* writeRule(
      "removeRule",
      HttpClientRequest.post(`${url}/removeRule`).pipe(
        HttpClientRequest.setUrlParam("priority", String(priority)),
      ),
    );
  }
});

// Rule methods take no request ID. After a lost answer, read the policy and
// recompute its pending rule changes before sending any further mutations.
const syncSecurityPolicyRules = Effect.fnUntraced(function* (
  context: SecurityPolicyRequest,
  updates: ReturnType<typeof securityPolicyUpdates>,
  rules: ReadonlyArray<EdgeSecurityPolicyRule>,
) {
  const syncRules = syncSecurityPolicyRulePass(context, updates, rules);
  for (let pass = 1; ; pass++) {
    const synced = yield* syncRules.pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => pass < ruleSyncPasses && isAmbiguousFailure(error),
        (lost) =>
          Effect.logWarning("Security policy rule sync lost its answer; rereading", lost).pipe(
            Effect.as(false),
          ),
      ),
    );
    if (synced) {
      break;
    }
  }
});

const reconcileSecurityPolicy = Effect.fn(function* ({
  id,
  news,
  output,
}: SecurityPolicyHookInput<"reconcile">) {
  const api = yield* makeEdgeComputeApi();
  const { project, name } = news;
  const resource = `Security policy ${name}`;
  const url = `${policiesUrl(project)}/${name}`;
  const description = yield* ownedDescription({ id, description: news.description });
  const context = { api, resource, project, url };
  const admitted = yield* admitSecurityPolicy(context, id, output?.id, news, description);
  if (admitted.type !== news.type) {
    return yield* EdgeComputeResourceNotConverged.make({
      resource,
      fields: ["type"],
    });
  }

  const updates = securityPolicyUpdates(context, admitted.id);
  const { read, write } = updates;
  if ((admitted.description ?? "") !== description) {
    yield* write(
      "patch",
      HttpClientRequest.patch(url).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          description,
          fingerprint: admitted.fingerprint,
        }),
      ),
    );
  }
  yield* syncSecurityPolicyRules(context, updates, news.rules);
  const live = yield* read("readback");

  const remaining = policyDrift(news, description, live);
  if (remaining.length > 0) {
    return yield* EdgeComputeResourceNotConverged.make({
      resource,
      fields: remaining,
    });
  }
  return toAttributes(project, live);
});

const deleteSecurityPolicy = Effect.fn(function* ({
  id,
  output,
}: SecurityPolicyHookInput<"delete">) {
  const api = yield* makeEdgeComputeApi();
  const resource = `Security policy ${output.name}`;
  const url = `${policiesUrl(output.project)}/${output.name}`;
  // A same-name object someone else recreated is not ours to delete.
  const live = yield* api.get(resource, url, LiveSecurityPolicy);
  if (live === undefined || !(yield* isAdmitted({ id, admittedId: output.id, live }))) {
    return;
  }
  const deleted = yield* api.delete(resource, url);
  if (deleted !== "gone") {
    yield* api.settle(resource, output.project, deleted, {
      ignore: ["RESOURCE_NOT_FOUND"],
    });
  }
});

/**
 * The provider of `EdgeSecurityPolicy`: insert with every rule, then keep
 * the description and rules in step with `addRule`, `patchRule` and
 * `removeRule`, waiting on each global operation.
 */
export const EdgeSecurityPolicyProvider = Provider.succeed(EdgeSecurityPolicy, {
  stables: ["project", "name", "id", "selfLink", "creationTimestamp"],
  diff: diffSecurityPolicy,
  read: readSecurityPolicy,
  reconcile: reconcileSecurityPolicy,
  delete: deleteSecurityPolicy,
});
