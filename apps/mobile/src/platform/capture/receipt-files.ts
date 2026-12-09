import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as EffectString from "effect/String";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { PlatformOperationFailed, tryPlatform } from "../platform-effect";
import {
  activeCaptureUserId,
  isCaptureEphemeral,
  registerCapturePurgeHook,
} from "./capture-session";

const fs = fromMobilePromise(() => import("expo-file-system"));

const purgeAllFiles = (): Promise<void> =>
  runMobileEffect(
    fs.pipe(
      Effect.flatMap(({ Directory, Paths }) =>
        tryPlatform(() => {
          const root = new Directory(Paths.document, "expense-capture");
          if (root.exists) root.delete();
        }),
      ),
      Effect.orElseSucceed(() => undefined),
    ),
  );

const purgeOtherUserFiles = (userId: string): Promise<void> =>
  runMobileEffect(
    fs.pipe(
      Effect.flatMap(({ Directory, Paths }) =>
        tryPlatform(() => {
          const root = new Directory(Paths.document, "expense-capture");
          if (!root.exists) return;
          for (const entry of root.list()) {
            if (entry.name !== userId) entry.delete();
          }
        }),
      ),
      Effect.orElseSucceed(() => undefined),
    ),
  );

registerCapturePurgeHook({
  purgeAll: purgeAllFiles,
  purgeOtherUsers: purgeOtherUserFiles,
});

const read = Effect.fn("ReceiptFiles.read")(function* (ref: string, limit: number) {
  const { File } = yield* fs;
  const file = yield* tryPlatform(() => new File(ref));
  return file.size > limit ? null : yield* fromMobilePromise(() => file.bytes());
});

const resolveReceiptFilename = (name: string): string => {
  // The multipart uploader uses the last URI segment as the filename.
  const basename = EffectString.trim(EffectString.replace(/[/\\]/g, "-")(name));
  return basename === "" || basename === "." || basename === ".." ? "receipt" : basename;
};

const save = Effect.fn("ReceiptFiles.save")(function* (
  key: string,
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
) {
  if (isCaptureEphemeral()) {
    return yield* PlatformOperationFailed.make({
      cause: "Capture persistence disabled in shared-device mode",
    });
  }
  const { Directory, File, Paths } = yield* fs;
  const userSegment = activeCaptureUserId() ?? "anon";
  const directory = yield* tryPlatform(() => {
    const dir = new Directory(Paths.document, "expense-capture", userSegment, key);
    dir.create({ idempotent: true, intermediates: true });
    return dir;
  });
  const file = yield* tryPlatform(() => new File(directory, resolveReceiptFilename(name)));
  yield* fromMobilePromise(() => file.write(bytes)).pipe(
    Effect.tapError(() => Effect.ignore(tryPlatform(() => directory.delete()))),
  );
  return file.uri;
});

const remove = Effect.fn("ReceiptFiles.remove")(function* (ref: string) {
  const { File } = yield* fs;
  yield* tryPlatform(() => {
    const directory = new File(ref).parentDirectory;
    if (directory.exists) directory.delete();
  });
});

export const readReceiptBytes: {
  (limit: number): (ref: string) => Promise<Uint8Array<ArrayBuffer> | null>;
  (ref: string, limit: number): Promise<Uint8Array<ArrayBuffer> | null>;
} = Fn.dual(
  2,
  (ref: string, limit: number): Promise<Uint8Array<ArrayBuffer> | null> =>
    runMobileEffect(read(ref, limit)),
);

export const saveReceiptBytes: {
  (name: string, bytes: Uint8Array<ArrayBuffer>): (key: string) => Promise<string>;
  (key: string, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<string>;
} = Fn.dual(
  3,
  (key: string, name: string, bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
    runMobileEffect(save(key, name, bytes)),
);

export const removeReceiptBytes = (ref: string): Promise<void> => runMobileEffect(remove(ref));
