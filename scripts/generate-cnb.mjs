// Refresh with curl -fsS https://api.cnb.cz/cnbapi/api-docs -o packages/adapters/openapi/cnb.swagger.json
import * as OpenApiGenerator from "@effect/openapi-generator/OpenApiGenerator";
import * as Effect from "effect/Effect";
import converter from "swagger2openapi";

const input = "packages/adapters/openapi/cnb.swagger.json";
const output = "packages/adapters/src/fx/generated/client.ts";
const spec = await Bun.file(input).json();
const path = "/cnbapi/exrates/daily";
if (!spec.paths[path]?.get || spec.host !== "api.cnb.cz")
  throw new Error("Unexpected ČNB API document");
// The Swagger document omits schemes and publishes an empty license object.
const { openapi } = await converter.convertObj(
  { ...spec, schemes: ["https"], paths: { [path]: spec.paths[path] } },
  {},
);
if (!openapi.info.license?.name) openapi.info.license = undefined;
const source = await Effect.runPromise(
  Effect.gen(function* () {
    const generator = yield* OpenApiGenerator.OpenApiGenerator;
    return yield* generator.generate(openapi, {
      name: "CnbApi",
      format: "httpapi",
      closeObjects: true,
    });
  }).pipe(Effect.provide(OpenApiGenerator.layerTransformerSchema)),
);
const generated = `// Generated from ${input} by bun run generate:cnb. Do not edit.
// @effect-diagnostics preferNamespaceImport:off missedPipeableOpportunity:off
import * as HttpApiClient from "effect/http-api/HttpApiClient";
${source}
export const make = HttpApiClient.make(CnbApi, {baseUrl: "${openapi.servers[0].url}"});
`;
const formatted =
  await Bun.$`bunx biome check --write --stdin-file-path=${output} < ${new Response(generated)}`
    .quiet()
    .text();
if (Bun.argv.includes("--check")) {
  if (formatted !== (await Bun.file(output).text()))
    throw new Error("Stale ČNB client. Run bun run generate:cnb.");
} else {
  await Bun.write(output, formatted);
}
