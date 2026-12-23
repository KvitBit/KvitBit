/** Seals a session's source files (rule I7) and rebuilds its import plan from them. */
import {
  type ImportFileInput,
  type ImportPlan,
  planImport,
  readSourceFile,
} from "@kvitbit/adapters/importers";
import { SecretBox } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Struct from "effect/Struct";
import type { ItemRow, SessionRow } from "./model";
import { database, type FileRow, type SealedFile } from "./store";

type Owner = Pick<SessionRow, "id" | "workspaceId">;

const aad = (session: Owner) => ({
  workspaceId: session.workspaceId,
  bookId: `import:${session.id}`,
});

export const sealFile = Effect.fn("ImportSessions.seal")(function* (
  session: Owner,
  id: string,
  file: ImportFileInput,
): Effect.fn.Return<SealedFile, ReturnType<typeof database>, SecretBox> {
  const box = yield* SecretBox;
  const sealed = yield* box
    .seal(aad(session), Redacted.make(file.content))
    .pipe(Effect.mapError(database));
  const read = Struct.pick(readSourceFile(file), ["format", "contents", "problem"]);
  return { id, name: file.name, ...read, sealed };
});

/** A file as the plan reads it. */
export interface OpenFile extends ImportFileInput {
  readonly id: string;
}

export const openFiles = Effect.fn("ImportSessions.open")(function* (
  session: Owner,
  files: ReadonlyArray<FileRow>,
) {
  const box = yield* SecretBox;
  return yield* Effect.forEach(
    files,
    (file) =>
      box.open(aad(session), file.sealed).pipe(
        Effect.mapBoth({
          onFailure: database,
          onSuccess: (content): OpenFile => ({
            id: file.id,
            name: file.name,
            content: Redacted.value(content),
          }),
        }),
      ),
    { concurrency: 1 },
  );
});

/** The plan with each item's corrections applied. */
export const planOf = ({
  session,
  files,
  items,
}: {
  readonly session: Pick<SessionRow, "include">;
  readonly files: ReadonlyArray<OpenFile>;
  readonly items: ReadonlyMap<string, ItemRow>;
}): ImportPlan =>
  planImport({
    files,
    include: session.include,
    edits: new Map(
      Arr.flatMap(Arr.fromIterable(items.values()), ({ key, edits }) =>
        edits === null ? [] : [[key, edits] as const],
      ),
    ),
  });
