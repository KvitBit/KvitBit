import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";
import { LedgerState, makeGcsLedger } from "../src/release/ledger";

const state: LedgerState = {
  phase: "idle",
  lkgManifest: { releaseId: "stable", imageDigest: "sha256:abc", revision: "stable", inputs: {} },
  candidateManifest: null,
  history: [],
};

test("pins the ledger read to metadata generation and CASes the next write", async () => {
  const calls: URL[] = [];
  const uploads: HttpClientRequest.HttpClientRequest[] = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      calls.push(url);
      if (request.method === "POST") {
        uploads.push(request);
        const matches = url.searchParams.get("ifGenerationMatch") === "9007199254740993";
        return HttpClientResponse.fromWeb(
          request,
          matches
            ? Response.json({ generation: "9007199254740994" })
            : new Response(null, { status: 412 }),
        );
      }
      return HttpClientResponse.fromWeb(
        request,
        Response.json(url.searchParams.has("alt") ? state : { generation: "9007199254740993" }),
      );
    }),
  );
  const ledger = await makeGcsLedger({
    bucket: "state",
    object: "prod/releases.json",
    accessToken: Effect.succeed("mock-token"),
  }).pipe(Effect.provideService(HttpClient.HttpClient, client), Effect.runPromise);
  const result = await Effect.runPromise(ledger.read);
  expect(result).toEqual({ ...state, generation: "9007199254740993" });
  expect(calls[1]?.searchParams.get("ifGenerationMatch")).toBe(result.generation);
  expect(await Effect.runPromise(ledger.write(result.generation, state))).toEqual({
    ...state,
    generation: "9007199254740994",
  });
  expect(calls[2]?.searchParams.get("name")).toBe("prod/releases.json");
  const uploadBody = uploads[0]?.body;
  const uploadText =
    uploadBody?._tag === "Uint8Array" ? new TextDecoder().decode(uploadBody.body) : undefined;
  const uploaded = await Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
    uploadText,
  ).pipe(Effect.runPromise);
  expect(uploaded).toEqual(state);
  await expect(ledger.write("1", state).pipe(Effect.runPromise)).rejects.toThrow("412");
});

test("decodes legacy rolling_back + adopting:true ledgers as adopting and re-encodes canonically", async () => {
  const legacyPayload = {
    phase: "rolling_back" as const,
    adopting: true as const,
    lkgManifest: state.lkgManifest,
    candidateManifest: {
      releaseId: "adopted",
      imageDigest: "sha256:def",
      revision: "adopted",
      inputs: {},
    },
    history: [],
  };
  const decoded = await Schema.decodeEffect(LedgerState)(legacyPayload).pipe(Effect.runPromise);
  expect(decoded.phase).toBe("adopting");
  expect("adopting" in decoded).toBe(false);

  const encoded = await Schema.encodeEffect(Schema.fromJsonString(LedgerState))(decoded).pipe(
    Effect.runPromise,
  );
  const parsed = await Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(encoded).pipe(
    Effect.runPromise,
  );
  expect(parsed).toEqual({
    phase: "adopting",
    lkgManifest: state.lkgManifest,
    candidateManifest: legacyPayload.candidateManifest,
    history: [],
  });
});
