import { describe, expect, test } from "bun:test";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunPath from "@effect/platform-bun/BunPath";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { GcsAccessTokens, GcsBlobStorage, LocalDiskBlobStorage } from "../../src/blob";

describe("LocalDiskBlobStorage.makeReader", () => {
  test("stats, lists with matchGlob, reads text/stream, and enforces symlink policy", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "kvitbit-bucket-reader-" });
        const dir = path.join(root, "workspaces/ws-1/expenses/exp-1/attachments");
        yield* fs.makeDirectory(dir, { recursive: true });
        const filePath = path.join(dir, "att-1");
        yield* fs.writeFileString(filePath, "hello reader");
        yield* fs.symlink(filePath, path.join(dir, "link-1"));

        const reader = yield* LocalDiskBlobStorage.makeReader({ root });
        const key = "workspaces/ws-1/expenses/exp-1/attachments/att-1";
        const stat = yield* reader.stat(key);
        const text = yield* reader.readText(key);
        const missing = yield* Effect.flip(reader.stat("../escape"));
        const listedSkip = yield* Stream.runCollect(
          reader.list({
            prefix: "workspaces/",
            matchGlob: "workspaces/*/expenses/*/attachments/*",
            symlinks: "skip",
          }),
        );
        const listedReject = yield* reader
          .list({ prefix: "workspaces/", symlinks: "reject" })
          .pipe(Stream.runCollect, Effect.flip);
        return { stat, text, missing, listedSkip, listedReject };
      }).pipe(Effect.scoped, Effect.provide([BunFileSystem.layer, BunPath.layer])),
    );

    expect(result.stat.key).toBe("workspaces/ws-1/expenses/exp-1/attachments/att-1");
    expect(result.stat.size).toBe(12);
    expect(result.stat.timestampMs).toBeGreaterThan(0);
    expect(result.text).toBe("hello reader");
    expect(result.missing._tag).toBe("BucketObjectNotFound");
    expect(Arr.map(result.listedSkip, (entry) => entry.key)).toEqual([
      "workspaces/ws-1/expenses/exp-1/attachments/att-1",
    ]);
    expect(result.listedReject._tag).toBe("BlobUnavailable");
  });
});

describe("GcsBlobStorage.makeReader", () => {
  test("stats metadata, rejects duplicate pageToken, and maps 404 to BucketObjectNotFound", async () => {
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        const url = new URL(request.url);
        if (url.pathname === "/storage/v1/b/test-bucket/o") {
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              items: [{ name: "a/b", timeCreated: "2026-01-01T00:00:00Z" }],
              nextPageToken: "loop",
            }),
          );
        }
        if (Str.endsWith(encodeURIComponent("mobile/manifest.json"))(url.pathname)) {
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              name: "mobile/manifest.json",
              size: "42",
              contentType: "application/json",
              updated: "2026-02-01T00:00:00Z",
            }),
          );
        }
        return HttpClientResponse.fromWeb(request, new Response("missing", { status: 404 }));
      }),
    );

    const layer = Layer.mergeAll(
      Layer.succeed(HttpClient.HttpClient, client),
      GcsAccessTokens.fromEffect(Effect.succeed("tok")),
    );

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const reader = yield* GcsBlobStorage.makeReader({
          bucket: "test-bucket",
          endpoint: "https://gcs.test",
          retries: 0,
        });
        const stat = yield* reader.stat("mobile/manifest.json");
        const missing = yield* Effect.flip(reader.stat("mobile/missing.json"));
        const loop = yield* reader.list({ prefix: "a/" }).pipe(Stream.runCollect, Effect.flip);
        return { stat, missing, loop };
      }).pipe(Effect.provide(layer)),
    );

    expect(result.stat).toEqual({
      key: "mobile/manifest.json",
      size: 42,
      contentType: "application/json",
      timestampMs: Date.parse("2026-02-01T00:00:00Z"),
    });
    expect(result.missing._tag).toBe("BucketObjectNotFound");
    expect(result.loop._tag).toBe("BlobUnavailable");
  });
});
