/**
 * Queued edits as pages show them (ADR-0014 "Confirmed state and the pending overlay"). A page
 * keeps the server's confirmed value and marks the records with undrained intents; it never
 * merges a queued payload into the confirmed value.
 */

import type { I18n } from "@kvitbit/ui-port";
import {
  type Intent,
  IntentKind,
  LocalStore,
  type OutboxScope,
  recordIdOf,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { copy } from "./i18n";

type Locale = I18n.Locale;

/**
 * The one page-side reader of raw outbox rows (ADR-0018): overlays, save guards and draft
 * restores read pending intents here, never through `store.outbox`, so presentation rules stay
 * in one seam. `test/verify/outbox-readers.test.ts` holds the allowlist of direct readers.
 */
export const pendingIntents = (scope: OutboxScope) =>
  Effect.flatMap(LocalStore, (store) => store.outbox(scope));

/** Intent states that wait on the user (Stale, Blocked, Unconfirmed, NeedsSignIn). */
const ATTENTION = new Set(["Stale", "Blocked", "Unconfirmed", "NeedsSignIn"]);

export const PendingEdit = Schema.Struct({
  intentId: Schema.String,
  kind: IntentKind,
  /** The confirmed record it edits; `null` for a queued create or a Workspace/account edit. */
  targetId: Schema.NullOr(Schema.String),
  /** Client-minted or server canonical record id for record intents, when known. */
  recordId: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  /** The intent waits on the user (see the shell's sync panel), not on the network. */
  attention: Schema.Boolean,
});
export type PendingEdit = typeof PendingEdit.Type;

export const pendingEdit = (intent: Intent): PendingEdit => ({
  intentId: intent.id,
  kind: intent.kind,
  targetId: intent.target?._tag === "Server" ? intent.target.id : null,
  recordId: recordIdOf(intent),
  attention: ATTENTION.has(intent.state._tag),
});

export const pendingEdits = (intents: ReadonlyArray<Intent>): ReadonlyArray<PendingEdit> =>
  Arr.map(intents, pendingEdit);

/** The queued edits of one confirmed record. */
export const pendingFor: {
  (id: string): (edits: ReadonlyArray<PendingEdit>) => ReadonlyArray<PendingEdit>;
  (edits: ReadonlyArray<PendingEdit>, id: string): ReadonlyArray<PendingEdit>;
} = Fn.dual(2, (edits: ReadonlyArray<PendingEdit>, id: string) =>
  Arr.filter(edits, (edit) => edit.targetId === id),
);

/** Queued creates of a kind (they have no confirmed row yet). */
export const pendingCreates: {
  (kind: IntentKind): (edits: ReadonlyArray<PendingEdit>) => ReadonlyArray<PendingEdit>;
  (edits: ReadonlyArray<PendingEdit>, kind: IntentKind): ReadonlyArray<PendingEdit>;
} = Fn.dual(2, (edits: ReadonlyArray<PendingEdit>, kind: IntentKind) =>
  Arr.filter(edits, (edit) => edit.kind === kind && edit.targetId === null),
);

const labels = copy({
  cs: { pending: "Čeká na synchronizaci", attention: "Vyžaduje pozornost" },
  en: { pending: "Waiting to sync", attention: "Needs attention" },
  pl: { pending: "Oczekuje na synchronizację", attention: "Wymaga uwagi" },
  sk: { pending: "Čaká na synchronizáciu", attention: "Vyžaduje pozornosť" },
  uk: { pending: "Очікує на синхронізацію", attention: "Потребує уваги" },
  vi: { pending: "Đang chờ đồng bộ", attention: "Cần chú ý" },
});

/** `PendingBadge` labels in the viewer's locale. */
export const pendingLabels = (locale: Locale) => ({
  label: labels(locale, "pending"),
  attentionLabel: labels(locale, "attention"),
});
