import { describe, expect, test } from "bun:test";
import { logAlertSink, makeRecordingAlertSink } from "@kvitbit/adapters/alerts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as References from "effect/References";

const alert = (topic: string, dedupeKey: string) => ({
  workspaceId: "ws_1",
  params: { topic, serverId: "book_1", reason: "unreachable" },
  resource: { type: "carddav_server", id: "book_1" },
  dedupeKey,
});

describe("AlertSink adapters", () => {
  test("recording sink dedupes on dedupeKey", async () => {
    const recorded = await Effect.runPromise(
      Effect.gen(function* () {
        const sink = yield* makeRecordingAlertSink();
        yield* sink.emit(alert("carddav.server_unstable", "book_1:o1"));
        yield* sink.emit(alert("carddav.server_unstable", "book_1:o1"));
        yield* sink.emit(alert("carddav.server_unstable", "book_1:o2"));
        return yield* sink.recorded;
      }),
    );
    expect(Arr.map(recorded, (a) => a.dedupeKey)).toEqual(["book_1:o1", "book_1:o2"]);
  });

  test("log sink logs damaged as error with annotations and no params", async () => {
    const lines: Array<{ level: string; annotations: object; message: unknown }> = [];
    const logger = Logger.make(({ logLevel, message, fiber }) => {
      lines.push({
        level: logLevel,
        annotations: { ...fiber.getRef(References.CurrentLogAnnotations) },
        message,
      });
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* logAlertSink.emit(alert("carddav.server_damaged", "k1"));
        yield* logAlertSink.emit(alert("carddav.server_unstable", "k2"));
      }).pipe(Effect.provide(Logger.layer([logger]))),
    );
    expect(Arr.map(lines, (l) => l.level)).toEqual(["Error", "Warn"]);
    expect(lines[0]?.annotations).toEqual({
      topic: "carddav.server_damaged",
      dedupeKey: "k1",
      workspaceId: "ws_1",
      resourceType: "carddav_server",
      resourceId: "book_1",
    });
    expect(Arr.map(lines, (l) => l.message)).toEqual([["Kvitbit alert"], ["Kvitbit alert"]]);
  });
});
