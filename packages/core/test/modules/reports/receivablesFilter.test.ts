import { describe, expect, test } from "bun:test";
import { Invalid, IsoDate, Reports } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { ReportsSourceFake, ReportsTestLayer } from "../../../src/modules/reports";
import { member, runTest, withoutStackTrace } from "../../helpers";
import { contactId, d, document } from "./fixtures";

const NOV = { from: IsoDate.make("2026-11-01"), to: IsoDate.make("2026-11-30") };

describe("Reports.run contactId filter", () => {
  test("filters receivables by contactId and rejects contactId on other report kinds", async () => {
    const owner = member("owner");
    const c1 = contactId(1);
    const c2 = contactId(2);
    const exit = await runTest(
      owner,
      Effect.gen(function* () {
        const fake = yield* ReportsSourceFake;
        yield* fake.seed({
          documents: [
            document(1, {
              contact: { id: c1, name: "Alpha s.r.o." },
              outstanding: d("1000"),
              settlement: "unpaid",
            }),
            document(2, {
              contact: { id: c2, name: "Beta s.r.o." },
              outstanding: d("2500"),
              settlement: "unpaid",
            }),
          ],
        });
        const reports = yield* Reports;
        const filtered = yield* reports.run(owner, {
          report: "receivables",
          period: NOV,
          contactId: c1,
        });
        const rejected = yield* Effect.exit(
          reports.run(owner, { report: "revenue", period: NOV, contactId: c1 }),
        );
        return { filtered, rejected };
      }).pipe(Effect.provide(ReportsTestLayer)),
    );
    const value = exit.pipe(Exit.getSuccess, Option.getOrThrow);
    expect(value.filtered).toMatchObject({
      report: "receivables",
      overdue: { count: 1 },
      buckets: expect.arrayContaining([
        expect.objectContaining({
          count: 1,
          documents: [expect.objectContaining({ contact: { id: c1, name: "Alpha s.r.o." } })],
        }),
      ]),
    });
    expect(value.rejected.pipe(withoutStackTrace)).toEqual(
      Exit.fail(
        Invalid.make({
          issues: [
            { path: ["contactId"], code: "request.malformed", params: { reason: "not_supported" } },
          ],
        }),
      ),
    );
  });
});
