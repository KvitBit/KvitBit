import { describe, expect, test } from "bun:test";
import {
  BankAccountInput,
  Conflict,
  CurrencyCode,
  Invalid,
  IsoDate,
  NotFound,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { NumberingSeries } from "../../../src/modules/numbering";
import {
  IssuerSnapshots,
  IssuerSnapshotsLive,
  makeWorkspaces,
  WorkspaceSnapshots,
  WorkspaceSnapshotsLive,
  WorkspacesRepo,
} from "../../../src/modules/workspaces";
import { StoreUnavailable } from "../../../src/store/CoreStore";
import { MemoryTables } from "../../../src/store/tables";
import { NumberingTestLayer } from "../../../src/testing";
import { accountOf, as, bankAccountView, failure, OWNER, scenario, seed, W } from "./harness";

const down = () => Effect.fail(StoreUnavailable.make({}));
const database = Unavailable.make({ dependency: "database" });
const invoice = { kind: "invoice", name: "Export", pattern: "EX-YYYY-NNN" } as const;
const today = IsoDate.make("2026-11-23");

const seriesOutage = (operation: "list" | "insert" | "update") =>
  Effect.gen(function* () {
    const tables = yield* MemoryTables;
    const failing = Layer.succeed(MemoryTables, {
      collection: (def) => ({ ...tables.collection(def), [operation]: down }),
    });
    return yield* makeWorkspaces.pipe(
      Effect.provide(NumberingTestLayer.pipe(Layer.provide(failing), Layer.fresh)),
    );
  });

describe("workspace numbering series failures", () => {
  test("default series creation and listing propagate table outages", () =>
    scenario(
      Effect.gen(function* () {
        const account = accountOf(OWNER);
        const broken = yield* seriesOutage("insert");
        const creation = yield* broken.create(account, { name: "Acme" }).pipe(as(account), failure);
        expect(creation).toEqual(database);
        const ws = yield* W;
        const mine = yield* ws.listMine(account).pipe(as(account));
        expect(mine).toEqual([]);
        const { owner } = yield* seed();
        const reader = yield* seriesOutage("list");
        const listing = yield* reader.listSeries(owner).pipe(as(owner), failure);
        expect(listing).toEqual(database);
      }),
    ));

  test("an existing series cannot be reassigned to another document kind", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        const { id } = yield* ws.configureSeries(owner, invoice).pipe(as(owner));
        const error = yield* ws
          .configureSeries(owner, { ...invoice, id, kind: "proforma" })
          .pipe(as(owner), failure);
        expect(error).toEqual(Conflict.make({ reason: "illegal_transition" }));
      }),
    ));

  test("creation, edits and demotion failures preserve the configured series and default", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        const { id } = yield* ws.configureSeries(owner, invoice).pipe(as(owner));
        const before = yield* ws.listSeries(owner).pipe(as(owner));
        const insert = yield* seriesOutage("insert");
        const update = yield* seriesOutage("update");
        const create = yield* insert
          .configureSeries(owner, { ...invoice, name: "Another" })
          .pipe(as(owner), failure);
        const edit = yield* update
          .configureSeries(owner, { ...invoice, id, name: "Renamed" })
          .pipe(as(owner), failure);
        const demote = yield* update
          .configureSeries(owner, { ...invoice, name: "Replacement", isDefault: true })
          .pipe(as(owner), failure);
        expect(create).toEqual(database);
        expect(edit).toEqual(database);
        expect(demote).toEqual(database);
        const after = yield* ws.listSeries(owner).pipe(as(owner));
        expect(after).toEqual(before);
      }),
    ));

  test("promotion errors roll back the settings write and report a missing series against its kind", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        const { id } = yield* ws.configureSeries(owner, invoice).pipe(as(owner));
        const before = yield* ws.current(owner).pipe(as(owner));
        const patch = { name: "Renamed", defaults: { preferredSeriesByKind: { invoice: id } } };
        const series = yield* NumberingSeries;
        const conflict = Conflict.make({ reason: "illegal_transition" });
        const missing = NotFound.make({ entity: "NumberingSeries", id });
        const invalid = Invalid.make({
          issues: [
            { path: ["defaults", "preferredSeriesByKind", "invoice"], code: "request.malformed" },
          ],
        });
        for (const [cause, expected] of [
          [StoreUnavailable.make({}), database],
          [conflict, conflict],
          [missing, invalid],
        ] as const) {
          const broken = yield* makeWorkspaces.pipe(
            Effect.provideService(NumberingSeries, {
              ...series,
              configure: () => Effect.fail(cause),
            }),
          );
          const error = yield* broken
            .updateSettings(owner, patch, before.revision)
            .pipe(as(owner), failure);
          expect(error).toEqual(expected);
          const after = yield* ws.current(owner).pipe(as(owner));
          expect(after).toEqual(before);
        }
      }),
    ));
});

describe("workspace snapshots", () => {
  test("only the chosen account is the currency default in both snapshot reads", () =>
    scenario(
      Effect.gen(function* () {
        const { owner, workspaceId } = yield* seed();
        const ws = yield* W;
        const save = (iban: string) =>
          ws
            .saveBankAccount(
              owner,
              BankAccountInput.make({ iban, currency: CurrencyCode.make("CZK") }),
            )
            .pipe(as(owner), Effect.flatMap(bankAccountView));
        const first = yield* save("CZ6508000000192000145399");
        const other = yield* save("CZ6907101781240000004159");
        const snapshots = yield* WorkspaceSnapshots;
        const snapshot = yield* snapshots.get(workspaceId, today);
        const account = yield* snapshots.bankAccount(workspaceId, other.id);
        expect(snapshot.bankAccounts).toHaveLength(2);
        expect(snapshot.bankAccounts).toContainEqual(
          expect.objectContaining({ id: first.id, isDefault: true }),
        );
        expect(snapshot.bankAccounts).toContainEqual(
          expect.objectContaining({ id: other.id, isDefault: false }),
        );
        expect(account.isDefault).toBe(false);
      }),
    ));

  test("workspace read failures reach the account snapshot and document issuer", () =>
    scenario(
      Effect.gen(function* () {
        const { owner, workspaceId } = yield* seed();
        const ws = yield* W;
        const account = yield* ws
          .saveBankAccount(
            owner,
            BankAccountInput.make({
              iban: "CZ6508000000192000145399",
              currency: CurrencyCode.make("CZK"),
            }),
          )
          .pipe(as(owner), Effect.flatMap(bankAccountView));
        const repo = yield* WorkspacesRepo;
        const broken = Layer.succeed(WorkspacesRepo, { ...repo, getWorkspace: down });
        const snapshots = yield* WorkspaceSnapshots.pipe(
          Effect.provide(WorkspaceSnapshotsLive.pipe(Layer.provide(broken), Layer.fresh)),
        );
        const issuer = yield* IssuerSnapshots.pipe(
          Effect.provide(
            IssuerSnapshotsLive.pipe(
              Layer.provide(Layer.succeed(WorkspaceSnapshots, snapshots)),
              Layer.fresh,
            ),
          ),
        );
        const bank = yield* failure(snapshots.bankAccount(workspaceId, account.id));
        const document = yield* failure(issuer.forDocument(owner, workspaceId, today));
        expect(bank).toEqual(StoreUnavailable.make({}));
        expect(document).toEqual(StoreUnavailable.make({}));
      }),
    ));
});
