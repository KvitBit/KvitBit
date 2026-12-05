import * as Arr from "effect/Array";
import * as Str from "effect/String";

export interface DocumentTitleInput {
  readonly contactName?: string | null;
  readonly number?: string | null;
  /** Shown in `meta` when `number` is absent (and as a last-resort `title` fallback). */
  readonly draftLabel?: string | null;
  /** Used only as a `title` fallback when no primary identifier is present. */
  readonly fallbackLabel?: string | null;
  /** Primary date or timestamp string (e.g. issuedOn, dueOn, or activity timestamp). */
  readonly date?: string | null;
  /** Additional metadata segments placed between `date` and `number`. */
  readonly extraMeta?: ReadonlyArray<string | null | undefined>;
  /** Omit contact name when the surrounding screen is already scoped to one contact. */
  readonly omitContact?: boolean;
}

export interface DocumentRowTitle {
  readonly title: string;
  readonly meta: ReadonlyArray<string>;
}

const clean = (value?: string | null): string | undefined => {
  if (value === undefined || value === null) return undefined;
  const trimmed = Str.trim(value);
  return trimmed === "" ? undefined : trimmed;
};

const uniqueMeta = (
  items: ReadonlyArray<string | null | undefined>,
  exclude: string,
): ReadonlyArray<string> => {
  const seen = new Set<string>(exclude === "" ? [] : [exclude]);
  const result: string[] = [];
  for (const raw of items) {
    const value = clean(raw);
    if (value === undefined || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
};

/**
 * Standard document row presentation: prioritizes the human-recognizable contact name
 * in the single-line title and places date + reference number in atomic `meta` segments
 * (amount belongs in the row's dedicated trailing column).
 *
 * When `omitContact` is true (e.g. inside a contact's detail screen), promotes the date
 * to the title and keeps the reference number in `meta`.
 */
export const documentRowTitle = (input: DocumentTitleInput): DocumentRowTitle => {
  const contact = input.omitContact === true ? undefined : clean(input.contactName);
  const number = clean(input.number);
  const draft = clean(input.draftLabel);
  const date = clean(input.date);
  const fallback = clean(input.fallbackLabel) ?? draft ?? "";
  const extra = input.extraMeta ?? [];
  const ref = number ?? draft;

  if (input.omitContact === true) {
    const title = date ?? number ?? fallback;
    return {
      title,
      meta: uniqueMeta([ref, ...extra], title),
    };
  }

  const title = contact ?? number ?? fallback;
  return {
    title,
    meta: uniqueMeta([date, ...extra, ref], title),
  };
};

/**
 * Compact single-line document title for browser tabs, app bars, and headings without
 * a separate subtitle line: `"GoodData s.r.o. · 2026-0001"` (falling back gracefully
 * when contact or number is absent).
 */
export const documentSingleLineTitle = (
  input: Pick<
    DocumentTitleInput,
    "contactName" | "number" | "draftLabel" | "fallbackLabel" | "date"
  >,
): string => {
  const contact = clean(input.contactName);
  const ref = clean(input.number) ?? clean(input.draftLabel);
  const date = clean(input.date);
  const fallback = clean(input.fallbackLabel) ?? "";
  const parts = Arr.filter(
    contact !== undefined ? [contact, ref ?? date] : [ref ?? date ?? fallback],
    (part): part is string => part !== undefined && part !== "",
  );
  return Arr.join(parts, " · ");
};
