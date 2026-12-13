import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { Intent } from "./schema";

const row = Schema.Record(Schema.String, Schema.Json);
const decodeRow = Schema.decodeUnknownOption(row);
const decodeList = Schema.decodeUnknownOption(Schema.Array(row));
const bySequence = Order.mapInput(Order.Number, (intent: Intent) => intent.seq);

const apply = (current: typeof row.Type, intent: Intent): typeof row.Type => {
  if (intent.target?._tag !== "Server" || intent.target.id !== current["id"]) return current;
  if (intent.state._tag === "Stale" || intent.state._tag === "Blocked") return current;
  if (intent.kind === "templates.removeSchedule") return { ...current, schedule: null };
  if (intent.kind !== "templates.update" || current["schedule"] !== null) return current;
  const input = decodeRow(intent.payload);
  if (Option.isNone(input) || !Predicate.isString(input.value["name"])) return current;
  return { ...current, name: input.value["name"], input: input.value };
};

/** Fold in storage order without modifying the server tag, revision or persisted snapshot. */
const overlayTemplates = (body: Schema.Json, intents: ReadonlyArray<Intent>): Schema.Json => {
  const rows = decodeList(body);
  if (Option.isNone(rows)) return body;
  const edits = Arr.sort(
    Arr.filter(
      intents,
      (i) => i.kind === "templates.update" || i.kind === "templates.removeSchedule",
    ),
    bySequence,
  );
  return Arr.map(rows.value, (item) => Arr.reduce(edits, item, apply));
};

/** Only patch a complete, permitted list. An empty tag forces the next full comparison. */
const confirmTemplate = (body: Schema.Json, reply: Schema.Json, create: boolean): Schema.Json => {
  const rows = decodeList(body);
  const saved = decodeRow(reply);
  if (Option.isNone(rows) || Option.isNone(saved)) return body;
  const value = saved.value;
  const revision = value["revision"];
  if (!(Predicate.isString(value["id"]) && Predicate.isNumber(revision))) return body;
  const index = Arr.findFirstIndex(rows.value, (item) => item["id"] === value["id"]);
  if (Option.isNone(index)) return create ? [value, ...rows.value] : body;
  const previous = rows.value[index.value]?.["revision"];
  if (!Predicate.isNumber(previous) || previous >= revision) return body;
  return Option.getOrElse(Arr.replace(rows.value, index.value, value), () => body);
};

export const TemplateOverlay = { overlayTemplates, confirmTemplate };
