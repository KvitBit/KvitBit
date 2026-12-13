import { formatMoney } from "@kvitbit/ui-port/format";
import { DraftPatch } from "@kvitbit/ui-port/local";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { I18n } from "../../i18n/i18n-provider";
import { Text } from "../../ui";
import { jsonFields } from "../shared/edit-model";
import {
  buildPendingDocumentPatch,
  computeLivePreview,
  draftFromPendingInput,
  type EditorDraft,
} from "./editor-model";
import type { EditorReferences } from "./editor-references";

const codec = Schema.toCodecJson(DraftPatch);
export function draftEdits({
  draft,
  baseline,
}: {
  readonly draft: EditorDraft;
  readonly baseline: EditorDraft;
}) {
  const patch = buildPendingDocumentPatch(draft, baseline);
  return Option.getOrNull(Schema.encodeOption(codec)(patch).pipe(Option.flatMap(jsonFields)));
}
export function reviewTotals({
  payload,
  draft,
  references,
  i18n: { t, locale },
}: {
  readonly payload: Schema.Json;
  readonly draft: EditorDraft;
  readonly references: EditorReferences;
  readonly i18n: I18n;
}) {
  const patch = Option.getOrNull(Schema.decodeOption(codec)(payload));
  if (patch?.lines === undefined || patch.contact === undefined) return null;
  const selected = draftFromPendingInput(
    {
      ...patch,
      kind: draft.kind,
      contact: patch.contact,
      lines: patch.lines,
      fx: patch.fx ?? undefined,
      emailTexts: patch.emailTexts ?? undefined,
    },
    { ...references, contact: null },
  );
  const { taxRegime, paymentRounding } = references.workspaceDefaults;
  const preview = computeLivePreview(selected, taxRegime, paymentRounding, null);
  if (preview === null) return null;
  return (
    <Text variant="titleMedium">
      {t("documents.editor.section.preview")} · {formatMoney(locale, preview.breakdown.gross)}
    </Text>
  );
}
