import { DocumentInput } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import type { Intent } from "./schema";
import { DraftPatch } from "./specs";

const decodeInput = Schema.decodeUnknownOption(Schema.toCodecJson(DocumentInput));
const decodePatch = Schema.decodeUnknownOption(Schema.toCodecJson(DraftPatch));
const bySeq = Order.mapInput(Order.Number, (row: Intent) => row.seq);

/** Reopen a local create with its later edits. No server id, number or totals exist yet. */
const pendingDraft = (
  rows: ReadonlyArray<Intent>,
  intentId: string,
): Option.Option<DocumentInput> => {
  const create = Arr.findFirst(
    rows,
    (row) => row.id === intentId && row.kind === "documents.createDraft",
  );
  if (Option.isNone(create)) return Option.none();
  if (create.value.state._tag === "Blocked" && create.value.state.reason === "lostAccess")
    return Option.none();
  let draft = decodeInput(create.value.payload);
  for (const row of Arr.sort(rows, bySeq)) {
    if (row.target?._tag !== "Pending" || row.target.intentId !== intentId) continue;
    if (row.kind === "documents.discardDraft") return Option.none();
    if (row.kind !== "documents.editDraft") continue;
    const patch = decodePatch(row.payload);
    if (Option.isNone(patch) || Option.isNone(draft)) return Option.none();
    const merged = { ...draft.value, ...patch.value };
    draft = Option.some({
      ...merged,
      contact: merged.contact ?? draft.value.contact,
      lines: merged.lines ?? draft.value.lines,
      fx: merged.fx ?? undefined,
      emailTexts: merged.emailTexts ?? undefined,
    });
  }
  return draft;
};

export const pendingDraftInput: {
  (intentId: string): (rows: ReadonlyArray<Intent>) => Option.Option<DocumentInput>;
  (rows: ReadonlyArray<Intent>, intentId: string): Option.Option<DocumentInput>;
} = Fn.dual(2, pendingDraft);
