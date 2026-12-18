/**
 * The BYO health probe (carddav-design §5, §5.1). The network call runs outside any
 * transaction; the health write, its alert and the schedule pauses commit together in one
 * `CoreStore.transaction`, so an alert exists if and only if its transition committed.
 * Idempotent on `(bookId, probeAttempt, nextProbeAt)`: a replayed or overtaken probe changes
 * nothing. Every committed state with a `nextProbeAt` requests its exact-time wake after commit.
 */

import { AddressBookId, type ContactId, type WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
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
import { AddressBookProbeJobs, type ProbeWake } from "./jobs";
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

/** How far ahead the daily safety net arms wakes: past the longest probe gap (one day). */
const SAFETY_NET_HORIZON_HOURS = 25;

const failure = (reason: FailureReason): HealthEvent => ({
  _tag: "Failure",
  source: "probe",
  reason,
});

/** Reachability as a health event; a sealed secret that fails to open is its own reason. */
const reach = Effect.fn("AddressBookProbe.reach")(function* (row: AddressBookHealthRow) {
  const anchors = yield* AddressBookAnchors;
  const remote = yield* RemoteAddressBook;
  const result = yield* anchors.connect(row).pipe(
    Effect.flatMap((connection) => remote.probe(connection)),
    Effect.result,
  );
  if (Result.isSuccess(result)) return { _tag: "Success", source: "probe" } satisfies HealthEvent;
  const error = result.failure;
  switch (error._tag) {
    case "CarddavUnavailable":
      return failure(error.reason);
    case "CarddavRefused":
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
  const addressBookId = AddressBookId.make(row.bookId);
  return intent === "pause"
    ? yield* pauseForContacts(row.workspaceId, addressBookId, contacts, ADDRESS_BOOK_DAMAGED)
    : yield* resumeForContacts(row.workspaceId, addressBookId, contacts, ADDRESS_BOOK_DAMAGED);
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
  const { nextProbeAt, probeAttempt } = step.next;
  if (nextProbeAt !== null) {
    const jobs = yield* AddressBookProbeJobs;
    yield* (yield* CoreStore).afterCommit(
      jobs.schedule({
        workspaceId: row.workspaceId,
        bookId: row.bookId,
        probeAttempt,
        dueAt: nextProbeAt,
      }),
    );
  }
  const paused = yield* applySchedules(row, step.schedules);
  const reason = event._tag === "Failure" ? event.reason : "ok";
  yield* Effect.forEach(
    step.alerts,
    (alert) => alerts.emit(alertInput(row, alert, step.next, reason, paused)),
    { concurrency: 1 },
  );
  return step;
});

const sameInstant = (a: string | null, b: string | null) =>
  a === null || b === null ? a === b : Date.parse(a) === Date.parse(b);

/**
 * Re-read under the transaction: only the probe this run was scheduled for may apply, so both
 * `probeAttempt` and `nextProbeAt` must still match. An edit resets `probeAttempt` to 0, and a
 * refresh can heal the book or move its outage, so the attempt alone does not identify a wake.
 */
const current = Effect.fn("AddressBookProbe.current")(function* (
  workspaceId: WorkspaceId,
  bookId: string,
  scheduled: { readonly attempt: number; readonly dueAt: string | null },
) {
  const repo = yield* AddressBookHealthRepo;
  const row = yield* repo
    .get(workspaceId, bookId)
    .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
  return row !== null &&
    row.probeAttempt === scheduled.attempt &&
    sameInstant(row.nextProbeAt, scheduled.dueAt)
    ? row
    : null;
});

/**
 * Probe one book for `attempt` and `dueAt` (the row's `probeAttempt` and `nextProbeAt` when the
 * wake was scheduled; a null `dueAt` probes a healthy book).
 */
export const probeBook = Effect.fn("AddressBookProbe.probeBook")(function* (
  workspaceId: WorkspaceId,
  bookId: string,
  attempt: number,
  dueAt: string | null,
) {
  const store = yield* CoreStore;
  const scheduled = { attempt, dueAt };
  const before = yield* current(workspaceId, bookId, scheduled);
  if (before === null) return { _tag: "Stale" } satisfies ProbeOutcome;
  const event = yield* reach(before);
  const now = yield* nowIso;
  const outageId = yield* newId();
  return yield* store.transaction(
    Effect.gen(function* () {
      const row = yield* current(workspaceId, bookId, scheduled);
      if (row === null) return { _tag: "Stale" } satisfies ProbeOutcome;
      const step = yield* commit(row, event, now, outageId);
      return { _tag: "Applied", transition: step } satisfies ProbeOutcome;
    }),
  );
});

/**
 * Books whose next probe is due within the safety-net horizon, for the daily probe cron to
 * (re)start one wake each: overdue ones run at once, the rest sleep until their `nextProbeAt`.
 */
export const dueProbes = Effect.fn("AddressBookProbe.dueProbes")(function* () {
  const repo = yield* AddressBookHealthRepo;
  const now = yield* DateTime.now;
  const until = DateTime.add(now, { hours: SAFETY_NET_HORIZON_HOURS });
  const rows = yield* repo.listDue(DateTime.formatIso(until));
  return EffectArray.flatMap(
    rows,
    (row): ReadonlyArray<ProbeWake> =>
      row.nextProbeAt === null
        ? []
        : [
            {
              workspaceId: row.workspaceId,
              bookId: row.bookId,
              probeAttempt: row.probeAttempt,
              dueAt: row.nextProbeAt,
            },
          ],
  );
});

/**
 * A confirmed 404/410 on one card is not a server failure (design §2, §5): mark that anchor
 * missing and pause only the schedules billing it.
 */
export const markCardMissing = Effect.fn("AddressBookProbe.markCardMissing")(function* (
  workspaceId: WorkspaceId,
  addressBookId: AddressBookId,
  contactId: ContactId,
) {
  const store = yield* CoreStore;
  const repo = yield* AddressBookHealthRepo;
  const at = yield* nowIso;
  return yield* store.transaction(
    Effect.gen(function* () {
      yield* repo.markMissing(workspaceId, contactId, at);
      return yield* pauseForContacts(
        workspaceId,
        addressBookId,
        [contactId],
        ADDRESS_BOOK_CARD_MISSING,
      );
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
        reason: error._tag === "CarddavRefused" ? "refused" : error.reason,
      };
