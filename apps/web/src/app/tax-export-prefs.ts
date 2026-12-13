/**
 * Per-workspace tax export choices (tax office, territorial office, taxpayer type) kept in this
 * browser's local `KeyValue` area, so the Reports panel starts from the last filing's values.
 */

import { TaxOfficeCode, TaxSubjectType, type WorkspaceId } from "@kvitbit/domain/contract";
import { LocalStore } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { SessionState } from "./session";

export const TaxExportPrefs = Schema.Struct({
  office: TaxOfficeCode,
  workplace: Schema.String,
  /** Null: taken from the business's legal form. */
  subjectType: Schema.NullOr(TaxSubjectType),
});
export type TaxExportPrefs = typeof TaxExportPrefs.Type;

const PrefsJson = Schema.fromJsonString(TaxExportPrefs);
const decodePrefs = Schema.decodeUnknownOption(PrefsJson);
const encodePrefs = Schema.encodeOption(PrefsJson);

export const taxExportPrefsKey = ({
  session,
  workspaceId,
}: {
  readonly session: SessionState;
  readonly workspaceId: WorkspaceId;
}) => {
  const userId = session._tag === "SignedIn" ? session.user.id : "";
  return `kvitbit:tax-export:${userId}:${workspaceId}`;
};

/** The stored choices, or null when absent, malformed or storage is blocked. */
export const readTaxExportPrefs = (key: string) =>
  Effect.flatMap(LocalStore, (store) => store.keyValue.get("local", key)).pipe(
    Effect.map((raw) => raw.pipe(Option.flatMap(decodePrefs), Option.getOrNull)),
  );

/** Never fails: blocked storage only loses the convenience (`KeyValue` ignores it). */
export const writeTaxExportPrefs = ({
  key,
  prefs,
}: {
  readonly key: string;
  readonly prefs: TaxExportPrefs;
}) =>
  Option.match(encodePrefs(prefs), {
    onNone: () => Effect.void,
    onSome: (json) => Effect.flatMap(LocalStore, (store) => store.keyValue.set("local", key, json)),
  });
