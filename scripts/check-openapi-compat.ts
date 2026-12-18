import { isDeepStrictEqual, parseArgs } from "node:util";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { runCommand } from "./check-migration-compat";

const Policy = Schema.Struct({
  mode: Schema.Literals(["pre-ga", "strict"]),
  reason: Schema.String,
  native: Schema.Int.check(Schema.isGreaterThan(0)),
  js: Schema.Int.check(Schema.isGreaterThan(0)),
});
type Policy = typeof Policy.Type;

const Document = Schema.Struct({
  paths: Schema.JsonObject,
  components: Schema.optional(Schema.JsonObject),
});
type Document = typeof Document.Type;

type Fields = Schema.JsonObject;
type Json = Schema.Json;
type Direction = "request" | "response";
type Compare = (before: Json | undefined, after: Json | undefined, direction: Direction) => boolean;

const isObject = (value: Json | undefined): value is Fields => Predicate.isObject(value);
const isArray = (value: Json | undefined): value is Schema.JsonArray => Arr.isArray(value);
const asFields = (value: Json | undefined): Fields => (isObject(value) ? value : {});
const asList = (value: Json | undefined): readonly Json[] => (isArray(value) ? value : []);

const annotations = new Set([
  "title",
  "description",
  "examples",
  "example",
  "default",
  "$comment",
  "deprecated",
  "externalDocs",
]);
const unordered = new Set(["required", "enum", "type", "anyOf", "allOf", "oneOf"]);
const encodeJson = Schema.encodeResult(Schema.fromJsonString(Schema.Json));
const jsonOrder = Order.mapInput(Order.String, (value: Json) =>
  Result.getOrElse(encodeJson(value), () => ""),
);

const sortedEntries = (record: Fields) =>
  Arr.sort(
    Rec.toEntries(record),
    Order.mapInput(Order.String, ([key]: readonly [string, Json]) => key),
  );

const normalizeField = (key: string, value: Json, document: Document, refs: readonly string[]) => {
  if (key === "properties" || key === "patternProperties") {
    return Rec.fromEntries(
      Arr.map(sortedEntries(asFields(value)), ([name, schema]) => [
        name,
        normalize(schema, document, refs),
      ]),
    );
  }
  const normalized = normalize(value, document, refs);
  return unordered.has(key) && isArray(normalized) ? Arr.sort(normalized, jsonOrder) : normalized;
};

const toJson = (document: Document): Json | undefined => ({
  paths: document.paths,
  components: document.components ?? {},
});

const resolveReference = (document: Document, ref: string): Json | undefined =>
  Str.startsWith(ref, "#/")
    ? Arr.reduce(
        Str.split(Str.slice(ref, 2), "/"),
        toJson(document),
        (target, key) =>
          asFields(target)[Str.replaceAll(Str.replaceAll(key, "~1", "/"), "~0", "~")],
      )
    : undefined;

const resolveObject = (
  document: Document,
  value: Json | undefined,
  refs = new Set<string>(),
): Fields => {
  const { $ref, ...fields } = asFields(value);
  if (!Predicate.isString($ref)) return fields;
  if (refs.has($ref)) return { ...fields, $ref };
  const target = resolveReference(document, $ref);
  return target === undefined
    ? { ...fields, $ref }
    : { ...resolveObject(document, target, new Set(refs).add($ref)), ...fields };
};

const normalize = (value: Json, document: Document, refs: readonly string[] = []): Json => {
  if (isArray(value)) return Arr.map(value, (item) => normalize(item, document, refs));
  if (!isObject(value)) return value;
  const { $ref, ...schema } = value;
  const own = Rec.fromEntries(
    Arr.filterMap(sortedEntries(schema), ([key, entry]) =>
      annotations.has(key)
        ? Result.failVoid
        : Result.succeed([key, normalizeField(key, entry, document, refs)] as const),
    ),
  );
  if (!Predicate.isString($ref)) return own;
  const target = resolveReference(document, $ref);
  if (target === undefined) return { ...own, $ref };
  const cycle = refs.indexOf($ref);
  if (cycle !== -1) return { ...own, $recursive: refs.length - cycle };
  const resolved = normalize(target, document, [...refs, $ref]);
  return Rec.isEmptyRecord(own) ? resolved : { allOf: [resolved, own] };
};

const enumValues = ({ const: literal, enum: values }: Fields) =>
  literal === undefined ? values : [literal];

const enumCompatible = (before: Fields, after: Fields) => {
  const next = enumValues(after);
  if (next === undefined) return true;
  const previous = enumValues(before);
  return (
    previous !== undefined &&
    Arr.every(asList(previous), (item) =>
      Arr.some(asList(next), (candidate) => isDeepStrictEqual(item, candidate)),
    )
  );
};

const typesCompatible = (
  before: Json | undefined,
  after: Json | undefined,
  direction: Direction,
) => {
  if (isDeepStrictEqual(before, after)) return true;
  if (after === undefined) return direction === "request";
  const previous = Predicate.isString(before) ? [before] : asList(before);
  const next = Predicate.isString(after) ? [after] : asList(after);
  return (
    previous.length > 0 &&
    Arr.every(
      previous,
      (type) => next.includes(type) || (type === "integer" && next.includes("number")),
    )
  );
};

const propertySchema = (properties: Fields, key: string, additional: Json | undefined) => {
  const value = Rec.has<string, Json>(properties, key) ? properties[key] : additional;
  return value === undefined || value === true ? {} : value;
};

const requestPropertiesCompatible = (
  before: Fields,
  after: Fields,
  previous: Fields,
  next: Fields,
) =>
  Arr.every(Rec.keys({ ...previous, ...next }), (key) =>
    schemaCompatible(
      propertySchema(previous, key, before["additionalProperties"]),
      propertySchema(next, key, after["additionalProperties"]),
      "request",
    ),
  );

const propertiesCompatible = (before: Fields, after: Fields, direction: Direction) => {
  const previous = asFields(before["properties"]);
  const next = asFields(after["properties"]);
  const requiredBefore = asList(before["required"]);
  const requiredAfter = asList(after["required"]);
  if (
    direction === "request" &&
    !Arr.every(requiredAfter, (name) => requiredBefore.includes(name))
  ) {
    return false;
  }
  if (
    direction === "response" &&
    !Arr.every(requiredBefore, (name) => requiredAfter.includes(name))
  ) {
    return false;
  }
  if (direction === "request") return requestPropertiesCompatible(before, after, previous, next);
  return Arr.every(
    Rec.toEntries(previous),
    ([key, value]) =>
      Rec.has<string, Json>(next, key) && schemaCompatible(value, next[key], direction),
  );
};

const lowerBounds = new Set([
  "minimum",
  "exclusiveMinimum",
  "minLength",
  "minItems",
  "minProperties",
  "minContains",
]);
const upperBounds = new Set([
  "maximum",
  "exclusiveMaximum",
  "maxLength",
  "maxItems",
  "maxProperties",
  "maxContains",
]);
const structural = new Set(["type", "enum", "const", "properties", "required", "items"]);

const constraintCompatible = (
  key: string,
  before: Json | undefined,
  after: Json | undefined,
  direction: Direction,
) => {
  if (isDeepStrictEqual(before, after)) return true;
  if (direction === "response") return false;
  if (key === "additionalProperties")
    return (
      after === undefined ||
      after === true ||
      (before === undefined && isDeepStrictEqual(after, {}))
    );
  if (!(lowerBounds.has(key) || upperBounds.has(key))) return false;
  if (after === undefined) return true;
  if (!(Predicate.isNumber(after) && Predicate.isNumber(before))) return false;
  if (lowerBounds.has(key)) return after <= before;
  return upperBounds.has(key) && after >= before;
};

const union = ({ anyOf, ...constraints }: Fields) =>
  Rec.isEmptyRecord(constraints) && isArray(anyOf) ? anyOf : undefined;

const structuralCompatible = (before: Fields, after: Fields, direction: Direction) =>
  typesCompatible(before["type"], after["type"], direction) &&
  enumCompatible(before, after) &&
  (direction === "request" ||
    (typesCompatible(after["type"], before["type"], direction) && enumCompatible(after, before))) &&
  propertiesCompatible(before, after, direction) &&
  schemaCompatible(before["items"], after["items"], direction);

const schemaCompatible: Compare = (before, after, direction) => {
  if (isDeepStrictEqual(before, after)) return true;
  if (before === undefined || after === undefined)
    return direction === "request" && after === undefined;
  if (Predicate.isBoolean(before) || Predicate.isBoolean(after))
    return direction === "request" && (after === true || before === false);
  const previous = asFields(before);
  const next = asFields(after);
  const previousUnion = union(previous);
  const nextUnion = union(next);
  if (previousUnion !== undefined || nextUnion !== undefined) {
    const previousBranches = previousUnion ?? [previous];
    const nextBranches = nextUnion ?? [next];
    const compatible = (baseBranch: Json, headBranch: Json) =>
      schemaCompatible(baseBranch, headBranch, direction);
    return (
      Arr.every(previousBranches, (baseBranch) =>
        Arr.some(nextBranches, (headBranch) => compatible(baseBranch, headBranch)),
      ) &&
      (direction === "request" ||
        Arr.every(nextBranches, (headBranch) =>
          Arr.some(previousBranches, (baseBranch) => compatible(baseBranch, headBranch)),
        ))
    );
  }
  return (
    structuralCompatible(previous, next, direction) &&
    Arr.every(
      Rec.keys({ ...previous, ...next }),
      (key) =>
        structural.has(key) || constraintCompatible(key, previous[key], next[key], direction),
    )
  );
};

const compareSchemas =
  (base: Document, head: Document): Compare =>
  (before, after, direction) =>
    schemaCompatible(
      before === undefined ? undefined : normalize(before, base),
      after === undefined ? undefined : normalize(after, head),
      direction,
    );

const parameterKey = (parameter: Fields) => {
  const name = String(parameter["name"]);
  const location = String(parameter["in"]);
  return `${location} ${location === "header" ? Str.toLowerCase(name) : name}`;
};

const parameters = (document: Document, path: Fields, operation: Fields) =>
  new Map(
    Arr.map([...asList(path["parameters"]), ...asList(operation["parameters"])], (value) => {
      const parameter = resolveObject(document, value);
      return [parameterKey(parameter), parameter] as const;
    }),
  );

const parameterIssues = (
  before: Map<string, Fields>,
  after: Map<string, Fields>,
  compatible: Compare,
) => [
  ...removedQueryParameters(before, after),
  ...Arr.flatMap([...after], ([key, next]) => {
    const previous = before.get(key);
    if (next["required"] === true && previous?.["required"] !== true)
      return [`new required parameter ${key}`];
    return previous !== undefined && !compatible(previous["schema"], next["schema"], "request")
      ? [`narrowed parameter schema for ${key}`]
      : [];
  }),
];

// OpenAPI can omit a query decoder that has no named parameters.
const removedQueryParameters = (before: Map<string, Fields>, after: Map<string, Fields>) =>
  Arr.flatMap([...before], ([key, parameter]) =>
    parameter["in"] === "query" && !after.has(key) ? [`removed parameter ${key}`] : [],
  );

const contentIssues = (
  before: Json | undefined,
  after: Json | undefined,
  direction: Direction,
  compatible: Compare,
) => {
  const next = asFields(after);
  return Arr.flatMap(Rec.toEntries(asFields(before)), ([media, value]) => {
    if (!Rec.has<string, Json>(next, media)) return [`removed ${media}`];
    return compatible(asFields(value)["schema"], asFields(next[media])["schema"], direction)
      ? []
      : [`changed ${media} schema`];
  });
};

const errorSchema = (response: Json | undefined, document: Document) => {
  const { description: _, ...wire } = resolveObject(document, response);
  // Media types and header names are keys, not schema annotations.
  return Rec.map(wire, (entries) =>
    Rec.map(asFields(entries), (value) => normalize(value, document)),
  );
};

const errorStatus = /^(?:[45](?:[0-9]{2}|XX)|default)$/;

const responseIssues = (before: Fields, after: Fields, base: Document, head: Document) =>
  Arr.flatMap(Rec.keys({ ...before, ...after }), (status) => {
    const previous = before[status];
    const next = after[status];
    if (errorStatus.test(status)) {
      return isDeepStrictEqual(errorSchema(previous, base), errorSchema(next, head)) &&
        Rec.has<string, Json>(before, status) === Rec.has<string, Json>(after, status)
        ? []
        : [`changed error response ${status}`];
    }
    if (!Rec.has<string, Json>(before, status)) return [];
    if (!Rec.has<string, Json>(after, status)) return [`removed response ${status}`];
    return Arr.map(
      contentIssues(
        resolveObject(base, previous)["content"],
        resolveObject(head, next)["content"],
        "response",
        compareSchemas(base, head),
      ),
      (issue) => `response ${status} ${issue}`,
    );
  });

const operationIssues = (
  base: Document,
  head: Document,
  beforePath: Fields,
  afterPath: Fields,
  before: Fields,
  after: Fields,
) => {
  const compatible = compareSchemas(base, head);
  const previousBody = resolveObject(base, before["requestBody"]);
  const nextBody = resolveObject(head, after["requestBody"]);
  return [
    ...parameterIssues(
      parameters(base, beforePath, before),
      parameters(head, afterPath, after),
      compatible,
    ),
    ...(nextBody["required"] === true && previousBody["required"] !== true
      ? ["new required request body"]
      : []),
    ...Arr.map(
      contentIssues(previousBody["content"], nextBody["content"], "request", compatible),
      (issue) => `request body ${issue}`,
    ),
    ...responseIssues(asFields(before["responses"]), asFields(after["responses"]), base, head),
  ];
};

const methods = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);
const versionedPath = /^\/api\/v[0-9]+(?:\/|$)/;

const operations = (path: Fields) => ({
  ...Rec.filter(path, (_, method) => methods.has(method)),
  ...asFields(path["x-oai-additionalOperations"]),
});

const pathIssues = (path: string, base: Document, head: Document) => {
  if (!Rec.has<string, Json>(head.paths, path)) return [`${path}: removed path`];
  const previous = resolveObject(base, base.paths[path]);
  const next = resolveObject(head, head.paths[path]);
  const nextOperations = operations(next);
  return Arr.flatMap(Rec.toEntries(operations(previous)), ([method, operation]) => {
    const prefix = `${Str.toUpperCase(method)} ${path}`;
    if (!Rec.has<string, Json>(nextOperations, method)) return [`${prefix}: removed method`];
    return Arr.map(
      operationIssues(
        base,
        head,
        previous,
        next,
        asFields(operation),
        asFields(nextOperations[method]),
      ),
      (issue) => `${prefix}: ${issue}`,
    );
  });
};

export const compatibilityIssues = ({ base, head }: { base: Document; head: Document }) =>
  Arr.sort(
    Arr.flatMap(Rec.keys(base.paths), (path) =>
      versionedPath.test(path) ? pathIssues(path, base, head) : [],
    ),
    Order.String,
  );

export const policyIssue = ({
  issues,
  base,
  head,
}: {
  issues: readonly string[];
  base: Policy;
  head: Policy;
}) => {
  if (base.mode === "strict" && head.mode !== "strict") {
    return "Strict mode cannot be downgraded.";
  }
  if (head.native < base.native || head.js < base.js) {
    return "Mobile compatibility floors cannot decrease.";
  }
  if (issues.length === 0) return;
  if (head.mode === "strict" || base.mode === "strict") {
    return "Strict mode requires breaking changes to use a new versioned API path.";
  }
  const reason = Str.trim(head.reason);
  if (
    reason !== "" &&
    reason !== Str.trim(base.reason) &&
    (head.native > base.native || head.js > base.js)
  ) {
    return;
  }
  return "Pre-GA breaks require a new API_BREAKING_CHANGE_REASON and a mobile floor increase.";
};

const readDocument = Schema.decodeUnknownEffect(Schema.fromJsonString(Document));
const readPolicy = Schema.decodeUnknownEffect(Schema.fromJsonString(Policy));

const documentProgram = `
  import { Api } from "./packages/api-contract/src/api.ts";
  import { fromApi } from "effect/http-api/OpenApi";
  console.log(JSON.stringify(fromApi(Api)));
`;

const policyProgram = (historical: boolean) => `
  const path = "./packages/api-contract/src/mobileFloor.ts";
  const floor = ${historical} && !(await Bun.file(path).exists()) ? {
    API_COMPAT_MODE: "pre-ga",
    API_BREAKING_CHANGE_REASON: "",
    MOBILE_MIN_SUPPORTED_VERSION_CODE: 1,
    MOBILE_MIN_SUPPORTED_JS_API_VERSION: 1,
  } : await import(path);
  console.log(JSON.stringify({
    mode: floor.API_COMPAT_MODE,
    reason: floor.API_BREAKING_CHANGE_REASON,
    native: floor.MOBILE_MIN_SUPPORTED_VERSION_CODE,
    js: floor.MOBILE_MIN_SUPPORTED_JS_API_VERSION,
  }));
`;

const command = Effect.fn("OpenApiCompat.command")(function* (
  executable: string,
  args: string[],
  cwd?: string,
) {
  const result = yield* runCommand(executable, args, cwd);
  if (result.exitCode !== 0)
    return yield* Effect.fail(
      `${executable} ${args[0] ?? ""} failed: ${Str.trim(result.stderr) || Str.trim(result.stdout)}`,
    );
  return Str.trim(result.stdout);
});

const snapshot = Effect.fn("OpenApiCompat.snapshot")(function* (
  revision: string,
  path: string,
  historical: boolean,
) {
  yield* Effect.acquireRelease(
    command("git", ["worktree", "add", "--detach", path, revision]),
    () =>
      command("git", ["worktree", "remove", "--force", path]).pipe(
        Effect.catch((error) => Console.error(error)),
      ),
  );
  yield* command("bun", ["install", "--frozen-lockfile", "--ignore-scripts"], path);
  const document = yield* command("bun", ["-e", documentProgram], path).pipe(
    Effect.flatMap(readDocument),
  );
  const policy = yield* command("bun", ["-e", policyProgram(historical)], path).pipe(
    Effect.flatMap(readPolicy),
  );
  return { document, policy };
});

const resolveRevision = (ref: string) =>
  command("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);

const main = Effect.fn("OpenApiCompat.main")(function* (args: string[]) {
  const options = yield* Effect.try({
    try: () => parseArgs({ args, options: { base: { type: "string" } } }).values,
    catch: String,
  });
  if (options.base === undefined)
    return yield* Effect.fail("Usage: bun scripts/check-openapi-compat.ts --base <ref>");
  const baseRef = yield* resolveRevision(options.base);
  const headRef = yield* resolveRevision("HEAD");
  const fs = yield* FileSystem.FileSystem;
  const temp = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-openapi-" });
  const base = yield* snapshot(baseRef, `${temp}/base`, baseRef !== headRef);
  const head = baseRef === headRef ? base : yield* snapshot(headRef, `${temp}/head`, false);
  const issues = compatibilityIssues({ base: base.document, head: head.document });
  const rejected = policyIssue({ issues, base: base.policy, head: head.policy });
  if (issues.length > 0) yield* Console.log(Arr.join(issues, "\n"));
  if (rejected !== undefined) {
    yield* Console.error(rejected);
    return 1;
  }
  yield* Console.log(
    issues.length === 0
      ? "No breaking OpenAPI changes."
      : `Approved pre-GA break: ${head.policy.reason}`,
  );
  return 0;
});

if (import.meta.main) {
  main(Bun.argv.slice(2)).pipe(
    Effect.scoped,
    Effect.catch((error) => Effect.as(Console.error(String(error)), 2)),
    Effect.tap((exitCode) =>
      Effect.sync(() => {
        process.exitCode = exitCode;
      }),
    ),
    Effect.provide(BunServices.layer),
    BunRuntime.runMain,
  );
}
