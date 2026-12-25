import { describe, expect, test } from "bun:test";
import {
  Conflict,
  Documents,
  Forbidden,
  IsoDate,
  RequestKey,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { CoreStore } from "../../../src/store/CoreStore";
import { fixing, onboard, registry } from "../../e2e/documents-fixtures";
import { account, member, runCore } from "../../helpers";

const ok = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (Exit.isFailure(exit)) {
    throw new Error(`Expected success:\n${Cause.pretty(exit.cause)}`);
  }
  return exit.value;
};

const dec = (s: string) => BigDecimal.fromStringUnsafe(s);

describe("Documents.importHistorical (L-09)", () => {
  test("preserves source number without advancing active numbering series, replays idempotently, and audits", async () => {
    const result = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner, buyer } = yield* onboard(account(), "vat_payer");
          const documents = yield* Documents;
          const workspaces = yield* Workspaces;
          const store = yield* CoreStore;

          const seriesBefore = yield* workspaces.listSeries(owner);
          const key = RequestKey.make("import:fakturoid:doc:2025-0042");
          const input = {
            kind: "invoice" as const,
            number: "HIST-2025-0042",
            contact: buyer,
            lines: [
              {
                description: "Historical consulting",
                quantity: dec("2"),
                unitPrice: dec("1000"),
                vat: "standard" as const,
              },
            ] as const,
            issuedOn: IsoDate.make("2025-05-10"),
            taxableSupplyOn: IsoDate.make("2025-05-10"),
            due: { on: IsoDate.make("2025-05-24") },
          };

          const imported = yield* documents.importHistorical(owner, input, { requestKey: key });
          const replayed = yield* documents.importHistorical(owner, input, { requestKey: key });
          const duplicate = yield* Effect.flip(
            documents.importHistorical(owner, input, {
              requestKey: RequestKey.make("import:fakturoid:doc:dup"),
            }),
          );
          const seriesAfter = yield* workspaces.listSeries(owner);
          const audit = yield* store.audit.history(owner.workspaceId, {
            entity: "Document",
            id: imported.id,
          });
          return { imported, replayed, duplicate, seriesBefore, seriesAfter, audit };
        }),
        { registry, fixings: [fixing({ date: "2025-05-10", eur: "25.00" })] },
      ),
    );

    expect(result.imported.number).toBe("HIST-2025-0042");
    expect(result.imported.status).toBe("issued");
    expect(result.imported.series).toBeNull();
    expect(result.replayed.id).toBe(result.imported.id);
    expect(result.duplicate).toEqual(Conflict.make({ reason: "duplicate" }));
    // Active numbering series counters must remain completely untouched.
    expect(result.seriesAfter).toEqual(result.seriesBefore);
    expect(EffectArray.map(result.audit, (e) => e.action)).toEqual(["document.import"]);
  });

  test("imports cancelled historical invoices directly as cancelled without issuing a Credit Note", async () => {
    const result = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner, buyer } = yield* onboard(account(), "vat_payer");
          const documents = yield* Documents;
          const cancelled = yield* documents.importHistorical(owner, {
            kind: "invoice",
            number: "HIST-2025-0099",
            contact: buyer,
            lines: [
              {
                description: "Cancelled service",
                quantity: dec("1"),
                unitPrice: dec("500"),
                vat: "standard",
              },
            ],
            issuedOn: IsoDate.make("2025-06-01"),
            taxableSupplyOn: IsoDate.make("2025-06-01"),
            due: { on: IsoDate.make("2025-06-15") },
            cancelled: true,
            cancellationReason: "Imported as cancelled from fakturoid",
          });
          const all = yield* documents.list(owner, {});
          return { cancelled, count: all.items.length };
        }),
        { registry, fixings: [fixing({ date: "2025-06-01", eur: "25.00" })] },
      ),
    );

    expect(result.cancelled.status).toBe("cancelled");
    expect(result.cancelled.locked).toBe(true);
    expect(result.cancelled.number).toBe("HIST-2025-0099");
    expect(result.count).toBe(1);
  });

  test("enforces import.run policy (owner/admin + workspace:write)", async () => {
    const result = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner, buyer } = yield* onboard(account(), "vat_payer");
          const documents = yield* Documents;
          const input = {
            kind: "invoice" as const,
            number: "HIST-2025-0001",
            contact: buyer,
            lines: [
              {
                description: "Item",
                quantity: dec("1"),
                unitPrice: dec("100"),
                vat: "standard" as const,
              },
            ] as const,
            issuedOn: IsoDate.make("2025-05-10"),
            due: { on: IsoDate.make("2025-05-24") },
          };
          const memberDenied = yield* Effect.flip(
            documents.importHistorical(member("member", { workspaceId: owner.workspaceId }), input),
          );
          const narrowScopeDenied = yield* Effect.flip(
            documents.importHistorical(
              member("owner", { workspaceId: owner.workspaceId, scopes: ["documents:write"] }),
              input,
            ),
          );
          return { memberDenied, narrowScopeDenied };
        }),
        { registry, fixings: [fixing({ date: "2025-05-10", eur: "25.00" })] },
      ),
    );

    expect(result.memberDenied).toEqual(Forbidden.make({ action: "import.run" }));
    expect(result.narrowScopeDenied).toEqual(Forbidden.make({ action: "import.run" }));
  });
});
