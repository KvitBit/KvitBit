/**
 * The webhooks guide, the JSON Schema and the OpenAPI `webhooks` object come from the payload
 * schemas and the delivery constants. Each check reads the published artefact and compares it
 * with the Effect schemas or constants directly, so a hand edit on either side fails here.
 */
import { describe, expect, test } from "bun:test";
import {
  AlertTopic,
  WEBHOOK_TEST_TOPIC,
  WEBHOOK_TOPIC_EVENTS,
  WebhookEvent,
  WebhookTestEvent,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as Str from "effect/String";
import {
  Api,
  DOC_PAGES,
  type DocBlock,
  type DocSection,
  docPageMarkdown,
  PersonalWebhookCreateInput,
  PersonalWebhookView,
  WEBHOOK_HEADERS,
  WEBHOOK_RETRY,
  WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS,
  WEBHOOK_ROTATE_GRACE_MAX_SECONDS,
  WEBHOOK_USER_AGENT,
  WEBHOOKS_SCHEMA_PATH,
  WebhookDeliveryView,
  WebhookRotateInput,
  WebhookView,
  webhookRetryDelays,
  webhooksJsonSchema,
} from "../../src";

const page = DOC_PAGES.webhooks;
const markdown = docPageMarkdown({ origin: "https://kvitbit.com" })(page);

const sectionsOf = (blocks: ReadonlyArray<DocBlock>): ReadonlyArray<DocSection> =>
  Arr.flatMap(blocks, (block) =>
    block._tag === "Section" ? [block, ...sectionsOf(block.blocks)] : [],
  );
const allSections = sectionsOf(page.blocks);

const blocksOf = (title: string): ReadonlyArray<DocBlock> =>
  Option.match(
    Arr.findFirst(allSections, (s) => s.title === title),
    { onNone: () => [], onSome: (s) => s.blocks },
  );

const rowsOf = (title: string): ReadonlyArray<ReadonlyArray<string>> =>
  Arr.flatMap(blocksOf(title), (block) => (block._tag === "Table" ? [block.rows] : []))[0] ?? [];

const unquote = Str.replaceAll("`", "");
const firstColumn = (title: string) => Arr.map(rowsOf(title), (row) => unquote(row[0] ?? ""));

/** Field names of a struct, plus `parent.child` for an inline (unnamed) object member. */
const fieldNames = (fields: Schema.Struct.Fields): ReadonlyArray<string> =>
  Arr.flatMap(Rec.toEntries(fields), ([name, field]) => {
    const members = field.ast._tag === "Union" ? field.ast.types : [field.ast];
    const nested = Arr.flatMap(members, (member) =>
      member._tag === "Objects" && SchemaAST.resolveIdentifier(member) === undefined
        ? Arr.map(member.propertySignatures, (p) => `${name}.${String(p.name)}`)
        : [],
    );
    return [name, ...nested];
  });

const keysOf = (fields: Schema.Struct.Fields) => Rec.keys(fields);

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

describe("webhooks guide parity", () => {
  test("the guide has its sections and one topic section per AlertTopic", () => {
    for (const title of [
      "Set up a webhook",
      "Rotate signing secrets",
      "Delivery log and redeliver",
      "Personal webhooks",
      "Payload",
      "Topics",
      "Test event",
      "Headers",
      "Retries",
    ]) {
      expect(blocksOf(title)).not.toHaveLength(0);
    }
    const topics = Arr.flatMap(blocksOf("Topics"), (b) => (b._tag === "Section" ? [b.title] : []));
    expect(topics).toEqual([...AlertTopic.literals]);
    expect(topics).toHaveLength(16);
  });

  test("the envelope table lists exactly every topic event's fields", () => {
    for (const topic of AlertTopic.literals) {
      expect(firstColumn("Payload")).toEqual([...fieldNames(WEBHOOK_TOPIC_EVENTS[topic].fields)]);
    }
  });

  test("each topic table lists exactly its params fields", () => {
    for (const topic of AlertTopic.literals) {
      expect(firstColumn(topic)).toEqual(keysOf(WEBHOOK_TOPIC_EVENTS[topic].fields.params.fields));
    }
  });

  test("the test event table lists exactly the webhook.test schema's fields", () => {
    expect(firstColumn("Test event")).toEqual(keysOf(WebhookTestEvent.fields));
  });

  test("every documented field has a type and a description", () => {
    const titles = ["Payload", "Test event", ...AlertTopic.literals];
    for (const row of Arr.flatMap(titles, rowsOf)) {
      expect(row[1]).not.toBe("");
      expect(row[2]).not.toBe("");
    }
  });

  test("the example body decodes with WebhookEvent", () =>
    run(
      Effect.gen(function* () {
        const examples = Arr.flatMap(blocksOf("Payload"), (b) =>
          b._tag === "Code" ? [b.code] : [],
        );
        expect(examples).toHaveLength(1);
        const event = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(WebhookEvent))(
          examples[0],
        );
        expect(event.topic).toBe("document.delivery_failed");
      }),
    ));

  test("the headers table names every signing header", () => {
    expect(firstColumn("Headers")).toEqual(
      expect.arrayContaining([...Rec.values(WEBHOOK_HEADERS), "user-agent", "content-type"]),
    );
    expect(markdown).toContain(WEBHOOK_USER_AGENT);
  });

  test("the retry table covers every retry and the summary matches the derived schedule", () => {
    const delays = webhookRetryDelays();
    const attempts = Arr.flatMap(rowsOf("Retries"), ([attempt = ""]) => {
      const [from = 0, to = from] = Arr.map(Str.split(attempt, " to "), Number);
      return Arr.makeBy(to - from + 1, (i) => from + i);
    });
    expect(attempts).toEqual(Arr.makeBy(delays.length, (i) => i + 2));
    const total = Arr.reduce(delays, 0, (sum, delay) => sum + delay);
    expect(total).toBeLessThanOrEqual(WEBHOOK_RETRY.windowSeconds);
    expect(total + WEBHOOK_RETRY.maxDelaySeconds).toBeGreaterThan(WEBHOOK_RETRY.windowSeconds);
    expect(markdown).toContain(`${delays.length + 1} attempts at most`);
  });

  test("the management tables list only real OpenAPI operations", () =>
    run(
      Effect.gen(function* () {
        const spec = yield* decodeSpec(Api.pipe(OpenApi.fromApi));
        for (const title of ["Set up a webhook", "Personal webhooks"]) {
          const rows = rowsOf(title);
          expect(rows).not.toHaveLength(0);
          for (const [method = "", path = ""] of rows) {
            const openApiPath = Str.replace(/:(\w+)/g, "{$1}")(unquote(path));
            expect(Rec.keys(spec.paths[openApiPath] ?? {})).toContain(Str.toLowerCase(method));
          }
        }
      }),
    ));
});

const OpenApiSpec = Schema.Struct({
  paths: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Json)),
  webhooks: Schema.Record(
    Schema.String,
    Schema.Struct({
      post: Schema.Struct({
        requestBody: Schema.Struct({
          content: Schema.Record(
            Schema.String,
            Schema.Struct({ schema: Schema.Struct({ $ref: Schema.String }) }),
          ),
        }),
      }),
    }),
  ),
  components: Schema.Struct({ schemas: Schema.Record(Schema.String, Schema.Json) }),
});
const decodeSpec = Schema.decodeUnknownEffect(OpenApiSpec);

const JsonSchemaDocument = Schema.Struct({
  $id: Schema.String,
  $ref: Schema.String,
  $defs: Schema.Record(
    Schema.String,
    Schema.Struct({ properties: Schema.optional(Schema.Record(Schema.String, Schema.Json)) }),
  ),
});

const Definitions = Schema.Struct({ $defs: Schema.Record(Schema.String, Schema.Json) });
const toJsonText = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const fromJsonText = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

const BODIES = [
  ...Arr.map(AlertTopic.literals, (topic) => [topic, WEBHOOK_TOPIC_EVENTS[topic]] as const),
  [WEBHOOK_TEST_TOPIC, WebhookTestEvent] as const,
];

describe("webhooks JSON Schema and OpenAPI parity", () => {
  test("the JSON Schema has the payload root and one definition per body", () =>
    run(
      Effect.gen(function* () {
        const document = yield* Schema.decodeUnknownEffect(JsonSchemaDocument)(webhooksJsonSchema);
        expect(document.$id).toBe(WEBHOOKS_SCHEMA_PATH);
        expect(document.$ref).toBe("#/$defs/WebhookPayload");
        for (const [, schema] of BODIES) {
          const id = SchemaAST.resolveIdentifier(schema.ast) ?? "";
          expect(Rec.keys(document.$defs[id]?.properties ?? {})).toEqual(keysOf(schema.fields));
        }
      }),
    ));

  test("every webhook schema reaches OpenAPI unchanged, so no REST component shadows one", () =>
    run(
      Effect.gen(function* () {
        const { $defs } = yield* Schema.decodeUnknownEffect(Definitions)(webhooksJsonSchema);
        const spec = yield* decodeSpec(Api.pipe(OpenApi.fromApi));
        for (const [name, definition] of Rec.toEntries($defs)) {
          const text = yield* toJsonText(definition);
          const expected = yield* fromJsonText(
            Str.replaceAll("#/$defs/", "#/components/schemas/")(text),
          );
          expect(spec.components.schemas[name]).toEqual(expected);
        }
      }),
    ));

  test("OpenAPI lists one webhook per topic plus webhook.test, each resolving to its schema", () =>
    run(
      Effect.gen(function* () {
        const generated = Api.pipe(OpenApi.fromApi);
        const spec = yield* decodeSpec(generated);
        expect(Rec.keys(spec.webhooks)).toEqual(Arr.map(BODIES, ([topic]) => topic));
        for (const [topic, schema] of BODIES) {
          const ref =
            spec.webhooks[topic]?.post.requestBody.content["application/json"]?.schema.$ref;
          const name = SchemaAST.resolveIdentifier(schema.ast) ?? "";
          expect(ref).toBe(`#/components/schemas/${name}`);
          expect(spec.components.schemas[name]).toBeDefined();
        }
        const text = yield* Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
          generated,
        );
        expect(text).not.toContain("#/$defs/");
      }),
    ));

  test("rotation, delivery log, and personal webhook schemas validate bounds and shapes", () => {
    const uuid7 = "01936f3e-7b4c-7d2a-9f1e-3c5a7b9d1e2f";
    expect(WEBHOOK_ROTATE_GRACE_DEFAULT_SECONDS).toBe(86_400);
    expect(WEBHOOK_ROTATE_GRACE_MAX_SECONDS).toBe(604_800);
    expect(Schema.is(WebhookRotateInput)({})).toBe(true);
    expect(Schema.is(WebhookRotateInput)({ gracePeriodSeconds: 0 })).toBe(true);
    expect(Schema.is(WebhookRotateInput)({ gracePeriodSeconds: 604_800 })).toBe(true);
    expect(Schema.is(WebhookRotateInput)({ gracePeriodSeconds: -1 })).toBe(false);
    expect(Schema.is(WebhookRotateInput)({ gracePeriodSeconds: 604_801 })).toBe(false);
    expect(
      Schema.is(WebhookView)({
        id: uuid7,
        name: "Ops",
        url: "https://hooks.example.com/kvitbit",
        topics: ["document.issued", "document.paid"],
        enabled: true,
        previousSecretExpiresAt: "2026-12-19T00:00:00.000Z",
        lastDeliveredAt: null,
        lastError: null,
        createdAt: "2026-12-18T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      Schema.is(WebhookDeliveryView)({
        id: uuid7,
        eventId: uuid7,
        topic: "document.paid",
        status: "delivered",
        httpStatus: 204,
        attempt: 1,
        durationMs: 42,
        error: null,
        redeliveredFromId: null,
        deliveredAt: "2026-12-18T00:00:00.000Z",
        createdAt: "2026-12-18T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      Schema.is(PersonalWebhookCreateInput)({
        name: "My hook",
        url: "https://hooks.example.com/me",
        workspaceFilterIds: [uuid7],
        topics: ["contact.created"],
      }),
    ).toBe(true);
    expect(
      Schema.is(PersonalWebhookView)({
        id: uuid7,
        name: "My hook",
        url: "https://hooks.example.com/me",
        workspaceFilterIds: null,
        topics: ["contact.created"],
        enabled: true,
        previousSecretExpiresAt: null,
        lastDeliveredAt: null,
        lastError: null,
        createdAt: "2026-12-18T00:00:00.000Z",
        updatedAt: "2026-12-18T00:00:00.000Z",
      }),
    ).toBe(true);
  });
});
