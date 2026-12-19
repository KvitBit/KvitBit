/**
 * `SystemNoticesRepo` (ADR-0009): operator System Notices with additive 6-locale JSONB `bodies`
 * (dual-writing legacy `body_cs`/`body_en` per ADR-0013). Global and not Workspace-scoped.
 */
import type { AlertSeverity, Localized } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { StoreUnavailable } from "../../store/CoreStore";

export type SystemNoticeBodies = {
  readonly cs: string;
  readonly en: string;
} & Partial<Localized<string>>;

export interface SystemNoticeRecord {
  readonly id: string;
  readonly severity: AlertSeverity;
  readonly bodies: SystemNoticeBodies;
  readonly startsAt: string;
  readonly endsAt: string | null;
  readonly dismissible: boolean;
  readonly createdAt: string;
}

type Fail = StoreUnavailable;

export class SystemNoticesRepo extends Context.Service<
  SystemNoticesRepo,
  {
    /** Active notices at `at` (defaults to now), critical first then newest first. */
    readonly listActive: (at?: string) => Effect.Effect<ReadonlyArray<SystemNoticeRecord>, Fail>;
    /** Inserts a notice (dual-writing `body_cs`, `body_en`, and `bodies` JSONB in SQL). */
    readonly insert: (row: SystemNoticeRecord) => Effect.Effect<SystemNoticeRecord, Fail>;
  }
>()("@kvitbit/core/modules/notifications/system-notices-repo/SystemNoticesRepo") {}

const SEVERITY_RANK: Readonly<Record<AlertSeverity, number>> = {
  info: 0,
  warning: 1,
  critical: 2,
};

const activeOrder = (a: SystemNoticeRecord, b: SystemNoticeRecord) => {
  const sev = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
  if (sev !== 0) return sev;
  if (a.createdAt === b.createdAt) return 0;
  return a.createdAt < b.createdAt ? 1 : -1;
};

/** In-memory `SystemNoticesRepo` (tests). */
export const SystemNoticesRepoMemory: Layer.Layer<SystemNoticesRepo> = Layer.effect(
  SystemNoticesRepo,
  Effect.gen(function* () {
    const rows = yield* Ref.make<ReadonlyArray<SystemNoticeRecord>>([]);
    return SystemNoticesRepo.of({
      listActive: Effect.fn("SystemNoticesRepo.listActive")(function* (at?: string) {
        const current = yield* DateTime.now;
        const now = at ?? DateTime.formatIso(current);
        const nowMs = Date.parse(now);
        const all = yield* Ref.get(rows);
        return EffectArray.filter(
          all,
          (r) =>
            Date.parse(r.startsAt) <= nowMs && (r.endsAt === null || Date.parse(r.endsAt) > nowMs),
        ).sort(activeOrder);
      }),
      insert: Effect.fn("SystemNoticesRepo.insert")((row) =>
        Ref.update(rows, (all) => [...all, row]).pipe(Effect.as(row)),
      ),
    });
  }),
);
