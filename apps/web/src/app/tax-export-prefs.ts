/**
 * Per-workspace tax export choices (tax office, territorial office, taxpayer type) kept in this
 * browser's localStorage, so the Reports panel starts from the last filing's values.
 */

import { TaxOfficeCode, TaxSubjectType, type WorkspaceId } from "@kvitbit/domain/contract";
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
const storageUnavailable = () => "storage-unavailable" as const;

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
  Effect.try({
    try: () => globalThis.localStorage.getItem(key),
    catch: storageUnavailable,
  }).pipe(
    Effect.map((raw) => (raw === null ? null : Option.getOrNull(decodePrefs(raw)))),
    Effect.orElseSucceed(() => null),
  );

/** Never fails: blocked storage only loses the convenience. */
export const writeTaxExportPrefs = ({
  key,
  prefs,
}: {
  readonly key: string;
  readonly prefs: TaxExportPrefs;
}) =>
  Option.match(encodePrefs(prefs), {
    onNone: () => Effect.void,
    onSome: (json) =>
      Effect.try({
        try: () => globalThis.localStorage.setItem(key, json),
        catch: storageUnavailable,
      }).pipe(Effect.ignore),
  });
