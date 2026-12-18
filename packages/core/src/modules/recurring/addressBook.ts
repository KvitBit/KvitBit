/**
 * Health-driven pauses of recurring schedules whose Template contact is anchored on a BYO
 * address book (carddav-design §5). Runs inside the caller's `CoreStore.transaction`, next
 * to the health write, using the sealed `AddressBookHealth` SystemJob caller.
 */

import type { AddressBookId, ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { pragueDate } from "../../engines/calendar";
import { systemCaller } from "../../internal/system";
import { appendAudit } from "../../shared/audit";
import { CoreStore } from "../../store/CoreStore";
import type { SchedulePauseReason, ScheduleRow } from "./repo";
import { legacyPauseColumns, RecurringRepo } from "./repo";
import { RecurringWakeups, requestWake } from "./wakeups";

/** Every schedule on the book, paused at day 7 of an outage; resumed when the book is healthy. */
export const ADDRESS_BOOK_DAMAGED = "address_book_damaged";
/** One card confirmed gone upstream (404/410); resumed only by a user. */
export const ADDRESS_BOOK_CARD_MISSING = "address_book_card_missing";

export type AddressBookPause = typeof ADDRESS_BOOK_DAMAGED | typeof ADDRESS_BOOK_CARD_MISSING;

const pauseOf = (why: AddressBookPause): SchedulePauseReason =>
  why === ADDRESS_BOOK_DAMAGED
    ? { _tag: "AddressBookDamaged" }
    : { _tag: "AddressBookCardMissing" };

const matchesPause = (pause: SchedulePauseReason | null, why: AddressBookPause): boolean =>
  why === ADDRESS_BOOK_DAMAGED
    ? pause?._tag === "AddressBookDamaged"
    : pause?._tag === "AddressBookCardMissing";

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
const today = Effect.map(Clock.currentTimeMillis, pragueDate);

/** Attached schedules of live Templates billing one of `contacts`. */
const schedulesFor = Effect.fn("schedulesFor")(function* (
  workspaceId: WorkspaceId,
  contacts: ReadonlyArray<ContactId>,
) {
  const repo = yield* RecurringRepo;
  const wanted = new Set<string>(contacts);
  const templates = yield* repo.listTemplates(workspaceId);
  const attached = yield* Effect.forEach(
    EffectArray.filter(templates, (t) => t.archivedAt === null && wanted.has(t.input.contact)),
    (t) => repo.attachedSchedule(workspaceId, t.id),
    { concurrency: 1 },
  );
  return EffectArray.getSomes(attached);
});

const write = Effect.fn("writePause")(
  function* (
    before: ScheduleRow,
    addressBookId: AddressBookId,
    applies: (row: ScheduleRow) => boolean,
    patch: Partial<ScheduleRow>,
    reason: string,
  ) {
    const repo = yield* RecurringRepo;
    const locked = yield* repo.lockSchedule(before.workspaceId, before.id);
    // Re-check under the lock: a concurrent run may have paused or resumed it meanwhile.
    if (!applies(locked)) return 0;
    const next = yield* repo.updateSchedule({ ...locked, ...patch }, locked.revision);
    // A resume wakes the held occurrence; a pause needs none (wakeOf is none while paused).
    const store = yield* CoreStore;
    const wakeups = yield* RecurringWakeups;
    yield* requestWake(next, store, wakeups);
    const caller = systemCaller(locked.workspaceId, {
      _tag: "AddressBookHealth",
      addressBookId,
    });
    yield* appendAudit(caller, {
      workspaceId: locked.workspaceId,
      subject: { entity: "Schedule", id: locked.id },
      action: patch.pausedAt === null ? "schedule.resume" : "schedule.pause",
      revision: next.revision,
      changes: [
        {
          path: "pausedError",
          before: legacyPauseColumns(locked.pause).pausedError,
          after: legacyPauseColumns(next.pause).pausedError,
        },
      ],
      reason,
    });
    return 1;
  },
  Effect.catchTag(["NotFound", "Conflict", "UniqueViolation"], (e) => Effect.die(e)),
);

/**
 * Whether a health pause `why` takes this schedule. Other pauses keep their reason, so a user
 * or IssueCode pause never turns into a health pause; a missing card overrides a damaged
 * book's pause, since reconnecting must not resume a schedule whose card is gone.
 */
const pausable =
  (why: AddressBookPause) =>
  (s: ScheduleRow): boolean =>
    s.nextOccurrence !== null &&
    (s.pausedAt === null ||
      (why === ADDRESS_BOOK_CARD_MISSING && matchesPause(s.pause, ADDRESS_BOOK_DAMAGED)));

const resumable =
  (why: AddressBookPause) =>
  (s: ScheduleRow): boolean =>
    s.pausedAt !== null && matchesPause(s.pause, why);

const sum = (counts: ReadonlyArray<number>) => EffectArray.reduce(counts, 0, (a, b) => a + b);

/** Pause the schedules billing `contacts` that `pausable` admits; returns how many. */
export const pauseForContacts = Effect.fn("Recurring.pauseForContacts")(function* (
  workspaceId: WorkspaceId,
  addressBookId: AddressBookId,
  contacts: ReadonlyArray<ContactId>,
  why: AddressBookPause,
) {
  const applies = pausable(why);
  const schedules = yield* schedulesFor(workspaceId, contacts);
  const at = yield* nowIso;
  const counts = yield* Effect.forEach(
    EffectArray.filter(schedules, applies),
    (s) => write(s, addressBookId, applies, { pausedAt: at, pause: pauseOf(why) }, why),
    { concurrency: 1 },
  );
  return sum(counts);
});

/**
 * Resume only the schedules paused with `why`. Like `Templates.resume`, the held occurrence
 * issues once on its wake (`catchUpThrough = today`, J1): never skipped, never doubled.
 */
export const resumeForContacts = Effect.fn("Recurring.resumeForContacts")(function* (
  workspaceId: WorkspaceId,
  addressBookId: AddressBookId,
  contacts: ReadonlyArray<ContactId>,
  why: AddressBookPause,
) {
  const applies = resumable(why);
  const schedules = yield* schedulesFor(workspaceId, contacts);
  const day = yield* today;
  const counts = yield* Effect.forEach(
    EffectArray.filter(schedules, applies),
    (s) =>
      write(
        s,
        addressBookId,
        applies,
        { pausedAt: null, pause: null, catchUpThrough: day },
        `${why} cleared`,
      ),
    { concurrency: 1 },
  );
  return sum(counts);
});
