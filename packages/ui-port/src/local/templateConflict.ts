import type { TemplateView, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Intent } from "./schema";
import type { LocalStoreShape } from "./store";

export const TemplateConflict = Schema.Struct({
  current: Schema.String,
  attempted: Schema.NullOr(Schema.String),
  revision: Schema.Int,
  canRetry: Schema.Boolean,
});
export type TemplateConflict = typeof TemplateConflict.Type;

export const isTemplateConflict = (intent: Intent) =>
  intent.state._tag === "Stale" &&
  (intent.kind === "templates.update" || intent.kind === "templates.removeSchedule");

// A retry accepts exactly the revision displayed, never a pending overlay or an offline fallback.
export const conflictTemplates = (store: LocalStoreShape, workspaceId: WorkspaceId) =>
  store
    .lookup({ kind: "templates", workspaceId, policy: "serverOnly" })
    .pipe(Effect.orElseSucceed((): ReadonlyArray<TemplateView> => []));

export const compareTemplate = (
  intent: Intent,
  templates: ReadonlyArray<TemplateView>,
): TemplateConflict | undefined => {
  if (!isTemplateConflict(intent) || intent.target?._tag !== "Server") return;
  const id = intent.target.id;
  const current = Arr.findFirst(templates, (item) => item["id"] === id);
  if (Option.isNone(current)) return;
  const row = current.value;
  const detach = intent.kind === "templates.removeSchedule";
  return {
    current: JSON.stringify(
      { name: row["name"], input: row["input"], schedule: row.schedule },
      null,
      2,
    ),
    attempted: detach ? null : JSON.stringify(intent.payload, null, 2),
    revision: row.revision,
    canRetry: row["archived"] !== true && detach === (row.schedule !== null),
  };
};
