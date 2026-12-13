/**
 * `DeliveryStatusLookup`: the narrow read port `Templates.runs` joins delivery status through
 * (core-ports 4.8: "delivery status is joined from `deliveries`"). The Documents module owns
 * deliveries; integration provides this from its repository. No authorize, no audit; runs inside
 * the caller's transaction. Board seam #399.
 */
import type { DeliveryId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type { StoreUnavailable } from "../../store/CoreStore";

export type DeliveryStatus = "queued" | "sending" | "sent" | "failed" | "skipped";

export class DeliveryStatusLookup extends Context.Service<
  DeliveryStatusLookup,
  {
    /** Status of each delivery of the Workspace; unknown and other-Workspace ids are absent. */
    readonly statuses: (
      workspaceId: WorkspaceId,
      ids: ReadonlyArray<DeliveryId>,
    ) => Effect.Effect<ReadonlyMap<DeliveryId, DeliveryStatus>, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/recurring/deliveries/DeliveryStatusLookup") {}

/** In-memory fake: `set` records a delivery's status; the lookup reads them back. Tests only. */
export class FakeDeliveryStatuses extends Context.Service<
  FakeDeliveryStatuses,
  {
    readonly set: (
      workspaceId: WorkspaceId,
      id: DeliveryId,
      status: DeliveryStatus,
    ) => Effect.Effect<void>;
  }
>()("@kvitbit/core/modules/recurring/deliveries/FakeDeliveryStatuses") {
  static readonly layer: Layer.Layer<DeliveryStatusLookup | FakeDeliveryStatuses> = Ref.make(
    new Map<string, DeliveryStatus>(),
  ).pipe(
    Effect.map((ref) => {
      const key = (ws: WorkspaceId, id: DeliveryId) => `${ws}/${id}`;
      return Context.make(
        FakeDeliveryStatuses,
        FakeDeliveryStatuses.of({
          set: Effect.fn("FakeDeliveryStatuses.set")((ws, id, status) =>
            Ref.update(ref, (m) => new Map(m).set(key(ws, id), status)),
          ),
        }),
      ).pipe(
        Context.add(
          DeliveryStatusLookup,
          DeliveryStatusLookup.of({
            statuses: Effect.fn("DeliveryStatusLookup.statuses")((ws, ids) =>
              ref.pipe(
                Ref.get,
                Effect.map((m) => {
                  const out = new Map<DeliveryId, DeliveryStatus>();
                  for (const id of ids) {
                    const status = m.get(key(ws, id));
                    if (status !== undefined) out.set(id, status);
                  }
                  return out;
                }),
              ),
            ),
          }),
        ),
      );
    }),
    Layer.effectContext,
  );
}
