/**
 * `AddressBookProbeJobs`: starts the exact-time probe wake for a book whose committed health
 * state has a `nextProbeAt`. Integration binds it to `AddressBookProbeWorkflow` keyed
 * `bookId:probeAttempt:dueAtMs`, which sleeps until `dueAt` and then probes. A lost start is
 * recovered by the daily probe safety net. `AddressBookProbeJobsMemory` records the wakes.
 */
import type { WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/** One scheduled probe: the attempt and the `nextProbeAt` it was scheduled for. */
export interface ProbeWake {
  readonly workspaceId: WorkspaceId;
  readonly bookId: string;
  readonly probeAttempt: number;
  /** ISO instant; the row's `nextProbeAt` when the wake was requested. */
  readonly dueAt: string;
}

export class AddressBookProbeJobs extends Context.Service<
  AddressBookProbeJobs,
  { readonly schedule: (wake: ProbeWake) => Effect.Effect<void> }
>()("@kvitbit/core/modules/addressBooks/jobs/AddressBookProbeJobs") {}

export class ScheduledProbeWakes extends Context.Service<
  ScheduledProbeWakes,
  Ref.Ref<ReadonlyArray<ProbeWake>>
>()("@kvitbit/core/modules/addressBooks/jobs/ScheduledProbeWakes") {}

export const AddressBookProbeJobsMemory: Layer.Layer<AddressBookProbeJobs | ScheduledProbeWakes> =
  Layer.effect(
    AddressBookProbeJobs,
    Effect.map(ScheduledProbeWakes, (scheduled) =>
      AddressBookProbeJobs.of({
        schedule: Effect.fn("AddressBookProbeJobs.schedule")((wake) =>
          Ref.update(scheduled, (all) => [...all, wake]),
        ),
      }),
    ),
  ).pipe(
    Layer.provideMerge(Layer.effect(ScheduledProbeWakes, Ref.make<ReadonlyArray<ProbeWake>>([]))),
  );
