import { describe, expect, test } from "bun:test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { attachCameraHost, capturePhoto, type PhotoRequest, takeInAppPhoto } from "./in-app-camera";

const withHost = <A>(run: (opened: () => PhotoRequest) => Effect.Effect<A>) =>
  Effect.gen(function* () {
    let open: PhotoRequest | null = null;
    const detach = attachCameraHost((request) => {
      open = request;
    });
    const opened = () => {
      if (open === null) throw new Error("no open request");
      return open;
    };
    return yield* run(opened).pipe(Effect.ensuring(Effect.sync(detach)));
  });

const camera = (shot: () => Promise<{ uri: string }>) => ({ takePictureAsync: shot });

describe("in-app camera bridge", () => {
  test("yields null when no host is mounted", async () => {
    expect(await Effect.runPromise(takeInAppPhoto())).toBeNull();
  });

  test("yields the URI of the photo the host captures", async () => {
    const uri = await Effect.runPromise(
      withHost((opened) =>
        Effect.gen(function* () {
          const pending = yield* Effect.forkChild(takeInAppPhoto());
          yield* Effect.sleep(5);
          yield* capturePhoto(
            opened(),
            camera(async () => ({ uri: "file:///shot.jpg" })),
          );
          return yield* Fiber.join(pending);
        }),
      ),
    );
    expect(uri).toBe("file:///shot.jpg");
  });

  test("a failed shot or a missing camera view settles the request as expected", async () => {
    const request = await Effect.runPromise(Deferred.make<string | null>());
    const failing = camera(async () => Promise.reject(new Error("busy")));
    await Effect.runPromise(capturePhoto(request, null));
    expect(request.pipe(Deferred.isDoneUnsafe)).toBe(false);
    await capturePhoto(request, failing).pipe(Effect.runPromise);
    expect(await request.pipe(Deferred.await, Effect.runPromise)).toBeNull();
  });

  test("detaching the host closes an open request empty", async () => {
    const uri = await Effect.runPromise(
      Effect.gen(function* () {
        let open: PhotoRequest | null = null;
        const detach = attachCameraHost((request) => {
          open = request;
        });
        const pending = yield* Effect.forkChild(takeInAppPhoto());
        yield* Effect.sleep(5);
        expect(open).not.toBeNull();
        detach();
        return yield* Fiber.join(pending);
      }),
    );
    expect(uri).toBeNull();
  });
});
