/**
 * `SystemNoticesRepo` (ADR-0009): operator System Notices with additive 6-locale JSONB `bodies`
 * (dual-writing legacy `body_cs`/`body_en` per ADR-0013). Global and not Workspace-scoped.
 */
import type { AlertSeverity, Localized } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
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
