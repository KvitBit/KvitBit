import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type LedgerState, makeGcsLedger } from "../src/release/ledger";

const state: LedgerState = {
  phase: "idle",
  lkgManifest: { releaseId: "stable", imageDigest: "sha256:abc", revision: "stable", inputs: {} },
  candidateManifest: null,
  history: [],
};

test("pins the ledger read to metadata generation and CASes the next write", async () => {
  const calls: URL[] = [];
  const uploads: RequestInit[] = [];
  const ledger = makeGcsLedger({
    bucket: "state",
    object: "prod/releases.json",
    accessToken: Effect.succeed("mock-token"),
    fetch: (url, init) => {
      const parsed = new URL(url);
      calls.push(parsed);
      if (init.method === "POST") {
        uploads.push(init);
        const matches = parsed.searchParams.get("ifGenerationMatch") === "9007199254740993";
        return Promise.resolve(
          matches
            ? Response.json({ generation: "9007199254740994" })
            : new Response(null, { status: 412 }),
        );
      }
      return Promise.resolve(
        Response.json(parsed.searchParams.has("alt") ? state : { generation: "9007199254740993" }),
      );
    },
  });
  const result = await Effect.runPromise(ledger.read);
  expect(result).toEqual({ ...state, generation: "9007199254740993" });
  expect(calls[1]?.searchParams.get("ifGenerationMatch")).toBe(result.generation);
  expect(await Effect.runPromise(ledger.write(result.generation, state))).toEqual({
    ...state,
    generation: "9007199254740994",
  });
  expect(calls[2]?.searchParams.get("name")).toBe("prod/releases.json");
  const uploaded = await Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
    uploads[0]?.body,
  ).pipe(Effect.runPromise);
  expect(uploaded).toEqual(state);
  await expect(ledger.write("1", state).pipe(Effect.runPromise)).rejects.toThrow("412");
});
