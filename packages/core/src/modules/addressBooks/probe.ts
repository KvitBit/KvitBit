/**
 * The BYO health probe (carddav-design §5, §5.1). The network call runs outside any
 * transaction; the health write, its alert and the schedule pauses commit together in one
 * `CoreStore.transaction`, so an alert exists if and only if its transition committed.
 * Idempotent on `(bookId, probeAttempt)`: a replayed or overtaken probe changes nothing.
 */

import type { ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { newId } from "../../shared/ids";
import { CoreStore, type StoreUnavailable } from "../../store/CoreStore";
import { type AlertInput, Alerts } from "../notifications/emit";
import {
  ADDRESS_BOOK_CARD_MISSING,
  ADDRESS_BOOK_DAMAGED,
  pauseForContacts,
  resumeForContacts,
} from "../recurring/addressBook";
import type { FailureReason, HealthAlert, HealthEvent, Transition } from "./health";
import { transition } from "./health";
import type { AddressBookHealthRow } from "./healthRepo";
import { AddressBookHealthRepo } from "./healthRepo";
import type {
  RemoteBookConnection,
  RemoteRefused,
  RemoteUnavailable,
  SecretBoxError,
} from "./ports";
import { RemoteAddressBook } from "./ports";

/** What the probe needs from the anchor store beyond the health row (stream B implements). */
export class AddressBookAnchors extends Context.Service<
  AddressBookAnchors,
  {
    /** Contacts anchored on the book (`contacts.book_id`), missing ones included. */
    readonly contactsOnBook: (
      workspaceId: WorkspaceId,
      bookId: string,
    ) => Effect.Effect<readonly ContactId[], StoreUnavailable>;
    /** Opens the sealed credentials into a workflow-timeout connection. */
    readonly connect: (
      row: AddressBookHealthRow,
    ) => Effect.Effect<RemoteBookConnection, SecretBoxError>;
  }
>()("@kvitbit/core/modules/addressBooks/probe/AddressBookAnchors") {}

export type ProbeOutcome =
  | { readonly _tag: "Applied"; readonly transition: Transition }
  /** The book is gone, or another run already processed this attempt. */
  | { readonly _tag: "Stale" };

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const failure = (reason: FailureReason): HealthEvent => ({
  _tag: "Failure",
  source: "probe",
  reason,
});

/** Reachability as a health event; a sealed secret that fails to open is its own reason. */
const reach = Effect.fn("AddressBookProbe.reach")(function* (row: AddressBookHealthRow) {
  const anchors = yield* AddressBookAnchors;
  const remote = yield* RemoteAddressBook;
  const result = yield* Effect.result(
    Effect.flatMap(anchors.connect(row), (connection) => remote.probe(connection)),
  );
  if (Result.isSuccess(result)) return { _tag: "Success", source: "probe" } satisfies HealthEvent;
  const error = result.failure;
  switch (error._tag) {
    case "RemoteUnavailable":
      return failure(error.reason);
    case "RemoteRefused":
      return failure("refused");
    case "SecretBoxError":
      return failure("sealed_credentials");
  }
});

const alertInput = (
  row: AddressBookHealthRow,
  alert: HealthAlert,
  next: Transition["next"],
  reason: string,
  pausedScheduleCount: number,
): AlertInput => ({
  workspaceId: row.workspaceId,
  actorUserId: null,
  resource: { type: "carddav_server", id: row.bookId },
  dedupeKey: alert.dedupeKey,
  params:
    alert.topic === "carddav.server_unstable"
      ? {
          topic: alert.topic,
          version: 1,
          serverId: row.bookId,
          serverName: row.name,
          consecutiveFailures: next.consecutiveFailures,
          reason,
        }
      : {
          topic: alert.topic,
          version: 1,
          serverId: row.bookId,
          serverName: row.name,
          pausedScheduleCount,
          reason,
        },
});

const applySchedules = Effect.fn("AddressBookProbe.applySchedules")(function* (
  row: AddressBookHealthRow,
  intent: Transition["schedules"],
) {
  if (intent === null) return 0;
  const contacts = yield* (yield* AddressBookAnchors).contactsOnBook(row.workspaceId, row.bookId);
  return intent === "pause"
    ? yield* pauseForContacts(row.workspaceId, contacts, ADDRESS_BOOK_DAMAGED)
    : yield* resumeForContacts(row.workspaceId, contacts, ADDRESS_BOOK_DAMAGED);
});

/** Writes one transition, its schedule intent and its alerts; call inside a transaction. */
const commit = Effect.fn("AddressBookProbe.commit")(function* (
  row: AddressBookHealthRow,
  event: HealthEvent,
  now: string,
  freshOutageId: string,
) {
  const repo = yield* AddressBookHealthRepo;
  const alerts = yield* Alerts;
  const step = transition({ bookId: row.bookId, state: row, event, now, freshOutageId });
  yield* repo.writeHealth(row.workspaceId, row.bookId, step.next);
  const paused = yield* applySchedules(row, step.schedules);
  const reason = event._tag === "Failure" ? event.reason : "ok";
  yield* Effect.forEach(
    step.alerts,
    (alert) => alerts.emit(alertInput(row, alert, step.next, reason, paused)),
    { concurrency: 1 },
  );
  return step;
});

/** Re-read under the transaction: only the attempt this run was started for may apply. */
const current = Effect.fn("AddressBookProbe.current")(function* (
  workspaceId: WorkspaceId,
  bookId: string,
  attempt: number,
) {
  const repo = yield* AddressBookHealthRepo;
  const row = yield* repo
    .get(workspaceId, bookId)
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  return row !== null && row.probeAttempt === attempt ? row : null;
});

/** Probe one book for `attempt` (the row's `probeAttempt` when it was found due). */
export const probeBook = Effect.fn("AddressBookProbe.probeBook")(function* (
  workspaceId: WorkspaceId,
  bookId: string,
  attempt: number,
) {
  const store = yield* CoreStore;
  const before = yield* current(workspaceId, bookId, attempt);
  if (before === null) return { _tag: "Stale" } satisfies ProbeOutcome;
  const event = yield* reach(before);
  const now = yield* nowIso;
  const outageId = yield* newId();
  return yield* store.transaction(
    Effect.gen(function* () {
      const row = yield* current(workspaceId, bookId, attempt);
      if (row === null) return { _tag: "Stale" } satisfies ProbeOutcome;
      const step = yield* commit(row, event, now, outageId);
      return { _tag: "Applied", transition: step } satisfies ProbeOutcome;
    }),
  );
});

/** Books whose next probe is due, for the probe cron to start one workflow each. */
export const dueProbes = Effect.fn("AddressBookProbe.dueProbes")(function* () {
  const repo = yield* AddressBookHealthRepo;
  const now = yield* nowIso;
  return yield* repo.listDue(now);
});

/**
 * A confirmed 404/410 on one card is not a server failure (design §2, §5): mark that anchor
 * missing and pause only the schedules billing it.
 */
export const markCardMissing = Effect.fn("AddressBookProbe.markCardMissing")(function* (
  workspaceId: WorkspaceId,
  contactId: ContactId,
) {
  const store = yield* CoreStore;
  const repo = yield* AddressBookHealthRepo;
  const at = yield* nowIso;
  return yield* store.transaction(
    Effect.gen(function* () {
      yield* repo.markMissing(workspaceId, contactId, at);
      return yield* pauseForContacts(workspaceId, [contactId], ADDRESS_BOOK_CARD_MISSING);
    }),
  );
});

/**
 * Feeds a refresh outcome into the health machine (design §5: any refresh success heals, a
 * transient failure while healthy opens an outage). Runs after the remote call, in its own
 * transaction with the transition's alerts and schedule intent.
 */
export const recordRefresh = Effect.fn("AddressBookProbe.recordRefresh")(function* (
  workspaceId: WorkspaceId,
  bookId: string,
  event: HealthEvent,
) {
  const store = yield* CoreStore;
  const repo = yield* AddressBookHealthRepo;
  const now = yield* nowIso;
  const outageId = yield* newId();
  return yield* store.transaction(
    Effect.gen(function* () {
      const row = yield* repo.get(workspaceId, bookId);
      return yield* commit(row, event, now, outageId);
    }),
  );
});

/** The health event of a remote card read: any answer (even 404) means the server is up. */
export const refreshEvent = (error: RemoteUnavailable | RemoteRefused | null): HealthEvent =>
  error === null
    ? { _tag: "Success", source: "refresh" }
    : {
        _tag: "Failure",
        source: "refresh",
        reason: error._tag === "RemoteRefused" ? "refused" : error.reason,
      };
