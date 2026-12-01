/**
 * Health-driven pauses of recurring schedules whose Template contact is anchored on a BYO
 * address book (carddav-design §5). Runs inside the caller's `CoreStore.transaction`, next
 * to the health write. The reason lives in `pausedError` (no IssueCode names it), so resume
 * can tell a health pause from a user pause or a missed-occurrences pause.
 */

import type { ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { pragueDate } from "../../engines/calendar";
import { systemCaller } from "../../internal/system";
import { appendAudit } from "../../shared/audit";
import type { ScheduleRow } from "./repo";
import { RecurringRepo } from "./repo";

/** Every schedule on the book, paused at day 7 of an outage; resumed when the book is healthy. */
export const ADDRESS_BOOK_DAMAGED = "address_book_damaged";
/** One card confirmed gone upstream (404/410); resumed only by a user. */
export const ADDRESS_BOOK_CARD_MISSING = "address_book_card_missing";

export type AddressBookPause = typeof ADDRESS_BOOK_DAMAGED | typeof ADDRESS_BOOK_CARD_MISSING;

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
  function* (before: ScheduleRow, patch: Partial<ScheduleRow>, reason: string) {
    const repo = yield* RecurringRepo;
    const locked = yield* repo.lockSchedule(before.workspaceId, before.id);
    const next = yield* repo.updateSchedule({ ...locked, ...patch }, locked.revision);
    // The pending occurrence names the System job; it is the one held back (J1).
    const occurrence = locked.nextOccurrence;
    if (occurrence !== null) {
      const caller = systemCaller(locked.workspaceId, {
        _tag: "RecurringIssuance",
        scheduleId: locked.id,
        occurrence,
      });
      yield* appendAudit(caller, {
        workspaceId: locked.workspaceId,
        subject: { entity: "Schedule", id: locked.id },
        action: patch.pausedAt === null ? "schedule.resume" : "schedule.pause",
        revision: next.revision,
        changes: [{ path: "pausedError", before: locked.pausedError, after: next.pausedError }],
        reason,
      });
    }
    return next;
  },
  Effect.catchTag(["NotFound", "Conflict", "UniqueViolation"], (e) => Effect.die(e)),
);

/**
 * Pause the running schedules billing `contacts`. Already paused ones keep their reason, so
 * a user pause never turns into a health pause. Returns how many were paused.
 */
export const pauseForContacts = Effect.fn("Recurring.pauseForContacts")(function* (
  workspaceId: WorkspaceId,
  contacts: ReadonlyArray<ContactId>,
  why: AddressBookPause,
) {
  const schedules = yield* schedulesFor(workspaceId, contacts);
  const running = EffectArray.filter(
    schedules,
    (s) => s.pausedAt === null && s.nextOccurrence !== null,
  );
  const at = yield* nowIso;
  yield* Effect.forEach(
    running,
    (s) => write(s, { pausedAt: at, pausedReason: null, pausedError: why }, why),
    { concurrency: 1 },
  );
  return running.length;
});

/**
 * Resume only the schedules paused with `why`. Like `Templates.resume`, the held occurrence
 * issues once on the next sweep (`catchUpThrough = today`, J1): never skipped, never doubled.
 */
export const resumeForContacts = Effect.fn("Recurring.resumeForContacts")(function* (
  workspaceId: WorkspaceId,
  contacts: ReadonlyArray<ContactId>,
  why: AddressBookPause,
) {
  const schedules = yield* schedulesFor(workspaceId, contacts);
  const paused = EffectArray.filter(schedules, (s) => s.pausedAt !== null && s.pausedError === why);
  const day = yield* today;
  yield* Effect.forEach(
    paused,
    (s) =>
      write(
        s,
        { pausedAt: null, pausedReason: null, pausedError: null, catchUpThrough: day },
        `${why} cleared`,
      ),
    { concurrency: 1 },
  );
  return paused.length;
});
