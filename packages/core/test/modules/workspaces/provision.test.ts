import { describe, expect, test } from "bun:test";
import {
  BankAccountInput,
  Conflict,
  CurrencyCode,
  Invalid,
  IssuingEntityPatch,
  RequestKey,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import { accountOf, as, failure, OWNER, scenario, W, workspaceView } from "./harness";

const VALID_IBAN = "CZ6508000000192000145399";

describe("Workspaces.provision", () => {
  test("atomically creates workspace, issuing entity, bank account and numbering series", () =>
    scenario(
      Effect.gen(function* () {
        const ws = yield* W;
        const account = accountOf(OWNER);
        const view = yield* as(account)(
          ws.provision(account, {
            workspace: { name: "Studio Atom", taxRegime: "vat_payer" },
            issuingEntity: IssuingEntityPatch.make({
              dic: "CZ27074358",
              phone: "+420123456789",
            }),
            bankAccount: BankAccountInput.make({
              name: "Main CZK",
              iban: VALID_IBAN,
              currency: CurrencyCode.make("CZK"),
              isDefault: true,
            }),
            series: [
              {
                kind: "invoice",
                name: "Custom Invoices",
                pattern: "FV-YYYY-NNNN",
                nextNumber: 10,
                isDefault: true,
              },
            ],
          }),
        );
        const parsed = yield* workspaceView(view);
        expect(parsed.slug).toBe(WorkspaceSlug.make("studio-atom"));
        expect(parsed.issuingEntity.dic).toBe("CZ27074358");
        expect(parsed.issuingEntity.phone).toBe("+420123456789");
        expect(parsed.bankAccounts).toHaveLength(1);
        expect(parsed.bankAccounts[0]).toMatchObject({
          name: "Main CZK",
          iban: VALID_IBAN,
          currency: "CZK",
          isDefault: true,
        });
        const member = yield* ws.enter(account, parsed.id, { scopes: "all", channel: "web" });
        const series = yield* ws.listSeries(member);
        expect(
          EffectArray.some(
            series,
            (s) => s.name === "Custom Invoices" && s.pattern === "FV-YYYY-NNNN" && s.isDefault,
          ),
        ).toBe(true);
      }),
    ));

  test("rolls back the entire workspace if bank account or series validation fails", () =>
    scenario(
      Effect.gen(function* () {
        const ws = yield* W;
        const account = accountOf(OWNER);
        const badBank = yield* ws
          .provision(account, {
            workspace: { name: "Rollback Bank" },
            bankAccount: BankAccountInput.make({
              name: "Bad",
              iban: "INVALID-IBAN",
              currency: CurrencyCode.make("CZK"),
            }),
          })
          .pipe(as(account), failure);
        expect(badBank).toBeInstanceOf(Invalid);
        const afterBank = yield* ws.listMine(account);
        expect(afterBank).toEqual([]);

        const badSeries = yield* ws
          .provision(account, {
            workspace: { name: "Rollback Series" },
            series: [{ kind: "invoice", name: "Broken", pattern: "NO-COUNTER" }],
          })
          .pipe(as(account), failure);
        expect(badSeries).toBeInstanceOf(Invalid);
        const afterSeries = yield* ws.listMine(account);
        expect(afterSeries).toEqual([]);
      }),
    ));

  test("replays the exact view for the same requestKey and rejects payload mismatch", () =>
    scenario(
      Effect.gen(function* () {
        const ws = yield* W;
        const account = accountOf(OWNER);
        const key = RequestKey.make("provision-key-1");
        const input = {
          workspace: { name: "Idempotent Studio" },
          bankAccount: BankAccountInput.make({
            name: "Main",
            iban: VALID_IBAN,
            currency: CurrencyCode.make("CZK"),
          }),
        };
        const first = yield* ws.provision(account, input, { requestKey: key });
        const replay = yield* ws.provision(account, input, { requestKey: key });
        expect(replay).toEqual(first);
        const listed = yield* ws.listMine(account);
        expect(listed).toHaveLength(1);

        const mismatch = yield* failure(
          ws.provision(account, { workspace: { name: "Different" } }, { requestKey: key }),
        );
        expect(mismatch).toEqual(Conflict.make({ reason: "idempotency_mismatch" }));
      }),
    ));
});
