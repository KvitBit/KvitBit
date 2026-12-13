import { ContactInput } from "@kvitbit/domain/contract";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { jsonFields } from "../shared/edit-model";
import { buildContactInput, type ContactFormState, validateContactForm } from "./model";

const encode = Schema.encodeOption(Schema.toCodecJson(ContactInput));
const fields = (form: ContactFormState) =>
  Option.getOrNull(encode(buildContactInput(form)).pipe(Option.flatMap(jsonFields)));

export function contactEdits({
  form,
  baseline,
}: {
  readonly form: ContactFormState;
  readonly baseline: ContactFormState;
}) {
  if (Rec.size(validateContactForm(form)) > 0) return null;
  const current = fields(form);
  const previous = fields(baseline);
  if (current === null || previous === null) return null;
  const changed = Rec.filter(current, (value, key) => !Equal.equals(value, previous[key]));
  if (changed["defaults"] === undefined) return changed;
  const before = Option.getOrElse(
    jsonFields(previous["defaults"]),
    (): Readonly<Record<string, Schema.Json>> => ({}),
  );
  const after = Option.getOrElse(
    jsonFields(current["defaults"]),
    (): Readonly<Record<string, Schema.Json>> => ({}),
  );
  const edits: Record<string, Schema.Json> = {};
  for (const key of new Set([...Rec.keys(before), ...Rec.keys(after)])) {
    if (!Equal.equals(before[key], after[key])) edits[`defaults.${key}`] = after[key] ?? null;
  }
  return { ...Rec.remove(changed, "defaults"), ...edits };
}
