import type { TemplateView, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Intent } from "./schema";
import type { LocalStoreService } from "./store";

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
const conflictTemplates = (store: LocalStoreService, workspaceId: WorkspaceId) =>
  store
    .lookup({ kind: "templates", workspaceId, policy: "serverOnly" })
    .pipe(Effect.orElseSucceed((): ReadonlyArray<TemplateView> => []));

const encode = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

const compareTemplate = (
  intent: Intent,
  templates: ReadonlyArray<TemplateView>,
): TemplateConflict | undefined => {
  if (!isTemplateConflict(intent) || intent.target?._tag !== "Server") return;
  const id = intent.target.id;
  const current = Arr.findFirst(templates, (item) => item["id"] === id);
  if (Option.isNone(current)) return;
  const row = current.value;
  const detach = intent.kind === "templates.removeSchedule";
  const server = encode({ name: row["name"], input: row["input"], schedule: row.schedule });
  const attempted = encode(intent.payload);
  if (Option.isNone(server) || Option.isNone(attempted)) return;
  return {
    current: server.value,
    attempted: detach ? null : attempted.value,
    revision: row.revision,
    canRetry: row["archived"] !== true && detach === (row.schedule !== null),
  };
};

export const TemplateConflicts = { read: conflictTemplates, compare: compareTemplate };
