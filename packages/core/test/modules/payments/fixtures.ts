/** Runners for the Payments tests: `PaymentsTestLayer` on in-memory ports, documents seeded. */
import type { Caller, TaxRegime } from "@kvitbit/domain/contract";
import type { CnbFixing } from "@kvitbit/domain/ports";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import type * as Layer from "effect/Layer";
import { NumberingSeries } from "../../../src/modules/numbering";
import { PaymentsTestLayer } from "../../../src/modules/payments";
import { CoreStore } from "../../../src/store/CoreStore";
import type { InMemoryPortsLive } from "../../../src/testing";
import { member, runTest, WORKSPACE_A, WORKSPACE_B } from "../../helpers";
import type { TestCaller } from "../../helpers/callerContext";
import { seed } from "../documents/fixtures";

export type Services =
  | Layer.Success<typeof PaymentsTestLayer>
  | Layer.Success<ReturnType<typeof InMemoryPortsLive>>
  | TestCaller;

const series = Effect.flatMap(CoreStore, (store) =>
  store.transaction(
    Effect.flatMap(NumberingSeries, (n) =>
      Effect.andThen(
        n.ensureDefaults(WORKSPACE_A, [
          "invoice",
          "proforma",
          "credit_note",
          "payment_tax_document",
        ]),
        n.ensureDefaults(WORKSPACE_B, ["invoice", "proforma", "credit_note"]),
      ),
    ),
  ),
).pipe(Effect.orDie);

interface RunOptions {
  readonly caller?: Caller;
  readonly regimeA?: TaxRegime;
  readonly fixings?: ReadonlyArray<CnbFixing>;
}

/** Runs `body` as `caller` (default owner) after seeding both Workspaces and their series. */
export const run = <A, E>({
  body,
  caller = member("owner"),
  regimeA,
  fixings = [],
}: RunOptions & { readonly body: Effect.Effect<A, E, Services> }): Promise<Exit.Exit<A, E>> =>
  runTest(
    caller,
    seed(regimeA, { seriesByKind: {} }).pipe(
      Effect.andThen(series),
      Effect.andThen(body),
      Effect.provide(PaymentsTestLayer),
    ),
    { fixings },
  );
