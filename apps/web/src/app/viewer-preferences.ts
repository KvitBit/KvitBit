/**
 * Unified typed Effect service for viewer-scoped browser preferences:
 * - UI preferences (`kvitbit.prefs` + `kb_prefs` cookie mirror for SSR)
 * - Last opened Workspace slug (`kvitbit.last-workspace` + `kb_last_ws` cookie mirror for SSR)
 * - Per-workspace tax export choices (`kvitbit:tax-export:<userId>:<workspaceId>`)
 */

import { TaxOfficeCode, TaxSubjectType, type WorkspaceId } from "@kvitbit/domain/contract";
import { LocalStore, type LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  PREFS_COOKIE,
  type Prefs,
  prefsFrom,
  readCookie,
  serializePrefs,
  writeCookie,
} from "./prefs";
import type { SessionState } from "./session";

const PREFS_STORAGE_KEY = "kvitbit.prefs";
const LAST_WORKSPACE_STORAGE_KEY = "kvitbit.last-workspace";
export const LAST_WORKSPACE_COOKIE = "kb_last_ws";

interface WorkspaceChoice {
  readonly slug: string;
  readonly closed: boolean;
}

const pickWorkspaceImpl = <W extends WorkspaceChoice>(
  workspaces: ReadonlyArray<W>,
  remembered: string | null,
): Option.Option<W> =>
  Arr.findFirst(workspaces, (w) => w.slug === remembered).pipe(
    Option.orElse(() => Arr.findFirst(workspaces, (w) => !w.closed)),
    Option.orElse(() => Arr.head(workspaces)),
  );

/** The remembered Workspace while still a member, else the first open one, else the first. */
export const pickWorkspace: {
  (
    remembered: string | null,
  ): <W extends WorkspaceChoice>(workspaces: ReadonlyArray<W>) => Option.Option<W>;
  <W extends WorkspaceChoice>(
    workspaces: ReadonlyArray<W>,
    remembered: string | null,
  ): Option.Option<W>;
} = Fn.dual(2, pickWorkspaceImpl);

export const TaxExportPrefs = Schema.Struct({
  office: TaxOfficeCode,
  workplace: Schema.String,
  /** Null: taken from the business's legal form. */
  subjectType: Schema.NullOr(TaxSubjectType),
});
export type TaxExportPrefs = typeof TaxExportPrefs.Type;

const TaxExportPrefsJson = Schema.fromJsonString(TaxExportPrefs);
const decodeTaxExportPrefs = Schema.decodeUnknownOption(TaxExportPrefsJson);
const encodeTaxExportPrefs = Schema.encodeOption(TaxExportPrefsJson);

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

const browserLanguages = (): ReadonlyArray<string> | undefined =>
  globalThis.navigator === undefined ? undefined : (navigator.languages ?? [navigator.language]);

const browserCookie = (name: string): string | undefined =>
  globalThis.document === undefined ? undefined : readCookie(document.cookie, name);

export interface ViewerPreferencesService {
  readonly loadPrefs: Effect.Effect<Prefs>;
  readonly savePrefs: (prefs: Prefs) => Effect.Effect<void>;
  readonly loadLastWorkspace: Effect.Effect<string | null>;
  readonly saveLastWorkspace: (slug: string) => Effect.Effect<void>;
  readonly readTaxExport: (key: string) => Effect.Effect<TaxExportPrefs | null>;
  readonly writeTaxExport: (input: {
    readonly key: string;
    readonly prefs: TaxExportPrefs;
  }) => Effect.Effect<void>;
}

const makeViewerPreferences = (store: LocalStoreService): ViewerPreferencesService => ({
  loadPrefs: store.keyValue.get("local", PREFS_STORAGE_KEY).pipe(
    Effect.map((stored) =>
      prefsFrom({
        stored: Option.getOrUndefined(stored),
        cookie: browserCookie(PREFS_COOKIE),
        languages: browserLanguages(),
      }),
    ),
  ),
  savePrefs: Effect.fn("ViewerPreferences.savePrefs")(function* (prefs: Prefs) {
    const json = serializePrefs(prefs);
    // Storage may be blocked while cookies still work; `KeyValue` ignores that failure.
    yield* store.keyValue.set("local", PREFS_STORAGE_KEY, json);
    writeCookie({ name: PREFS_COOKIE, value: json });
  }),
  loadLastWorkspace: store.keyValue.get("local", LAST_WORKSPACE_STORAGE_KEY).pipe(
    Effect.map((stored): string | null => {
      if (Option.isSome(stored) && stored.value !== "") return stored.value;
      const fromCookie = browserCookie(LAST_WORKSPACE_COOKIE);
      return fromCookie !== undefined && fromCookie !== "" ? fromCookie : null;
    }),
  ),
  saveLastWorkspace: Effect.fn("ViewerPreferences.saveLastWorkspace")(function* (slug: string) {
    yield* store.keyValue.set("local", LAST_WORKSPACE_STORAGE_KEY, slug);
    writeCookie({ name: LAST_WORKSPACE_COOKIE, value: slug });
  }),
  readTaxExport: (key) =>
    store.keyValue
      .get("local", key)
      .pipe(Effect.map((raw) => raw.pipe(Option.flatMap(decodeTaxExportPrefs), Option.getOrNull))),
  writeTaxExport: ({ key, prefs }) =>
    Option.match(encodeTaxExportPrefs(prefs), {
      onNone: () => Effect.void,
      onSome: (json) => store.keyValue.set("local", key, json),
    }),
});

export class ViewerPreferences extends Context.Service<
  ViewerPreferences,
  ViewerPreferencesService
>()("@kvitbit/web/app/viewer-preferences/ViewerPreferences") {
  static readonly layer: Layer.Layer<ViewerPreferences, never, LocalStore> = LocalStore.pipe(
    Effect.map(makeViewerPreferences),
    Layer.effect(this),
  );
}
