/**
 * Wire-codec encoding for MCP tool outputs and JSON resources (http-mcp-contracts §6.5, §6.7).
 *
 * Every tool output is encoded with `Schema.toCodecJson(def.output)` so `structuredContent`
 * matches the JSON Schema advertised by `tools/list`.
 */
import { MCP_TOOLS, type McpToolName } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const TOOL_OUTPUT_ENCODERS = new Map(
  Arr.map(MCP_TOOLS, (tool) => {
    // The contract registry erases service requirements. All its output schemas encode without services.
    const codec = Schema.make<Schema.Codec<Schema.Unknown["Type"], Schema.Json>>(
      Schema.toCodecJson(tool.output).ast,
    );
    return [tool.name, Schema.encodeEffect(codec)] as const;
  }),
);

/** Encodes structured content with the tool's advertised wire codec. */
export const encodeToolOutput = Effect.fn("encodeToolOutput")(function* <A>(
  name: McpToolName,
  value: A,
) {
  const encode = TOOL_OUTPUT_ENCODERS.get(name);
  if (encode === undefined) {
    return yield* Effect.die(new Error(`Missing output encoder for MCP tool: ${name}`));
  }
  const json = yield* encode(value).pipe(Effect.orDie);
  return yield* Schema.decodeUnknownEffect(Schema.JsonObject)(json).pipe(Effect.orDie);
});

/** Creates a wire-codec JSON encoder for an MCP resource schema. */
export const makeResourceEncoder =
  <S extends Schema.Encoder<Schema.Unknown["Type"]>>(schema: S) =>
  <A>(value: A) =>
    Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(value).pipe(Effect.orDie);
