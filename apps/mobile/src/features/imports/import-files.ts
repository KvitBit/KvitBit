import type { ImportFile } from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { getDocumentAsync } from "expo-document-picker";
import { cacheDirectory, deleteAsync, writeAsStringAsync } from "expo-file-system/legacy";
import { shareAsync } from "expo-sharing";
import { decodeImportExport } from "./import-encoding";

export interface PickedImportFile extends ImportFile {
  readonly uri: string;
}

class ImportFileUnavailable extends Schema.TaggedError<
  ImportFileUnavailable,
  { readonly brand: unique symbol }
>()("ImportFileUnavailable", { cause: Schema.optionalKey(Schema.Unknown) }) {}

const fileOperation = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => ImportFileUnavailable.make({ cause }) });

export const pickImportFiles = Effect.fn("imports.pickNativeFiles")(function* () {
  const { File } = yield* fileOperation(() => import("expo-file-system"));
  const picked = yield* fileOperation(() =>
    getDocumentAsync({ multiple: true, copyToCacheDirectory: true }),
  );
  if (picked.canceled) return [];
  const cleanup = Effect.forEach(
    picked.assets,
    ({ uri }) => Effect.ignore(fileOperation(() => deleteAsync(uri, { idempotent: true }))),
    { concurrency: 1, discard: true },
  );
  return yield* Effect.forEach(
    picked.assets,
    ({ name, uri }) =>
      fileOperation(() => new File(uri).bytes()).pipe(
        Effect.flatMap(decodeImportExport),
        Effect.map((content): PickedImportFile => ({ name, content, uri })),
      ),
    { concurrency: 1 },
  ).pipe(Effect.ensuring(cleanup));
});

export const shareImportReport = Effect.fn("imports.shareNativeReport")(function* (csv: string) {
  if (cacheDirectory === null) return yield* ImportFileUnavailable.make({});
  const uri = `${cacheDirectory}import-report.csv`;
  yield* fileOperation(() => writeAsStringAsync(uri, csv));
  yield* fileOperation(() => shareAsync(uri, { mimeType: "text/csv" }));
});
