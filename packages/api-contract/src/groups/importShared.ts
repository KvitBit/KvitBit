/** Schemas shared by one-shot imports and import sessions. */

import * as Schema from "effect/Schema";

export const ImportProviderIdSchema = Schema.Literals([
  "fakturoid",
  "idoklad",
  "vyfakturuj",
  "mpohoda",
  "superfaktura",
  "fakturaonline",
  "other",
]);

export const ImportFilePayload = Schema.Struct({
  name: Schema.NonEmptyString,
  content: Schema.String,
});

export const ImportIncludeSchema = Schema.Struct({
  contacts: Schema.Boolean,
  documents: Schema.Boolean,
  payments: Schema.Boolean,
  expenses: Schema.Boolean,
});
