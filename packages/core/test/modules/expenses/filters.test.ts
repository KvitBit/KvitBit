import { describe, expect, test } from "bun:test";
import { ContactId, Expenses, Invalid } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import { decodeSummary, FakeSupplierDirectory } from "../../../src/modules/expenses";
import { member, WORKSPACE_A, withoutStackTrace } from "../../helpers";
import { czkInput, record, SUPPLIER_CONTACT, scenario } from "./fixtures";

const SECOND_SUPPLIER = ContactId.make("01900000-0000-7000-8000-0000000c0099");

describe("Expenses.list supplierContactId filter and summary field", () => {
  test("populates supplierContactId on ExpenseSummary and filters by supplierContactId", async () => {
    const owner = member("owner");
    const exit = await scenario(
      Effect.gen(function* () {
        const dir = yield* FakeSupplierDirectory;
        yield* Ref.update(dir.contacts, (list) => [
          ...list,
          {
            workspaceId: WORKSPACE_A,
            contactId: SECOND_SUPPLIER,
            name: "Druhý dodavatel s.r.o.",
            ico: "45274649",
            dic: "CZ45274649",
            country: "CZ",
          },
        ]);
        yield* record({ ...czkInput, supplier: { contact: SUPPLIER_CONTACT } });
        yield* record({ ...czkInput, supplier: { contact: SECOND_SUPPLIER } });
        yield* record({ ...czkInput, supplier: { manual: { name: "Manual Vendor" } } });
        const expenses = yield* Expenses;
        const all = yield* expenses.list(owner, {});
        const onlyA = yield* expenses.list(owner, { supplierContactId: SUPPLIER_CONTACT });
        const onlyB = yield* expenses.list(owner, { supplierContactId: SECOND_SUPPLIER });
        const paged = yield* expenses.list(owner, { limit: 1 });
        const mismatch =
          paged.nextCursor === null
            ? null
            : yield* Effect.exit(
                expenses.list(owner, {
                  supplierContactId: SUPPLIER_CONTACT,
                  cursor: paged.nextCursor,
                }),
              );
        return {
          all: EffectArray.map(all.items, (item) => decodeSummary(item)),
          onlyA: EffectArray.map(onlyA.items, (item) => decodeSummary(item)),
          onlyB: EffectArray.map(onlyB.items, (item) => decodeSummary(item)),
          mismatch,
        };
      }),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    if (!Exit.isSuccess(exit)) return;
    expect(exit.value.all).toHaveLength(3);
    expect(exit.value.onlyA).toHaveLength(1);
    expect(exit.value.onlyA[0]?.supplierContactId).toBe(SUPPLIER_CONTACT);
    expect(exit.value.onlyB).toHaveLength(1);
    expect(exit.value.onlyB[0]?.supplierContactId).toBe(SECOND_SUPPLIER);
    expect(EffectArray.some(exit.value.all, (item) => item.supplierContactId === null)).toBe(true);
    expect(exit.value.mismatch?.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Invalid.make({ issues: [{ path: ["cursor"], code: "page.cursor_mismatch" }] })),
    );
  });
});
