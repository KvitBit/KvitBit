import { expect, test } from "bun:test";
import { WorkspacesRepo } from "@kvitbit/core";
import { Caller, IsoDate, UserId, type WorkspaceId, Workspaces } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runSqlCore } from "./conformance/sqlCore";

const OWNER_ID = UserId.make("01900000-0000-7000-8000-0000000000aa");
const OWNER_ACCOUNT = Caller.account({
  userId: OWNER_ID,
  email: "owner@kvitbit.test",
  locale: "cs",
  channel: "web",
});

const storedPeriods = Effect.fn("storedPeriods")(function* (workspaceId: WorkspaceId) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ effective_from: string; regime: string; position: number }>`
    select to_char(effective_from, 'YYYY-MM-DD') as effective_from, regime, position
    from tax_regime_periods
    where workspace_id = ${workspaceId}
    order by position asc
  `;
});

test("tax_regime_periods stores each period's history index as position and reads it back in order", async () => {
  const exit = await runSqlCore({
    options: { users: [{ userId: OWNER_ID, name: "Owner", email: "owner@kvitbit.test" }] },
    effect: Effect.gen(function* () {
      const workspaces = yield* Workspaces;
      const repo = yield* WorkspacesRepo;
      const member = yield* workspaces.create(OWNER_ACCOUNT, {
        name: "Position s.r.o.",
        taxRegime: "non_vat_payer",
        ico: "25596641",
        address: { street: "Václavská 1", city: "Praha", postalCode: "11000", country: "CZ" },
      });
      const created = yield* repo.getWorkspace(member.workspaceId);
      const vat = { regime: "vat_payer", effectiveFrom: IsoDate.make("2027-01-01") } as const;
      const identified = {
        regime: "identified_person",
        effectiveFrom: IsoDate.make("2027-06-01"),
      } as const;
      const history = [...created.taxRegimes, vat, identified];
      yield* repo.updateWorkspace({ ...created, taxRegimes: history }, created.revision);
      const afterGrow = yield* storedPeriods(member.workspaceId);
      const grown = yield* repo.getWorkspace(member.workspaceId);

      // Rewriting the history renumbers the remaining periods from 0.
      const shrunk = [...created.taxRegimes, identified];
      yield* repo.updateWorkspace({ ...grown, taxRegimes: shrunk }, grown.revision);
      const afterShrink = yield* storedPeriods(member.workspaceId);
      const reread = yield* repo.getWorkspace(member.workspaceId);
      return { history, afterGrow, grown, shrunk, afterShrink, reread };
    }),
  });
  const { history, afterGrow, grown, shrunk, afterShrink, reread } = await Effect.runPromise(exit);

  expect(afterGrow).toEqual([
    { effective_from: "2026-11-23", regime: "non_vat_payer", position: 0 },
    { effective_from: "2027-01-01", regime: "vat_payer", position: 1 },
    { effective_from: "2027-06-01", regime: "identified_person", position: 2 },
  ]);
  expect(grown.taxRegimes).toEqual(history);
  expect(afterShrink).toEqual([
    { effective_from: "2026-11-23", regime: "non_vat_payer", position: 0 },
    { effective_from: "2027-06-01", regime: "identified_person", position: 1 },
  ]);
  expect(reread.taxRegimes).toEqual(shrunk);
});
