import { describe, expect, test } from "bun:test";
import type { TaxChild, TaxChildYear, TaxProfile } from "@kvitbit/domain/contract";
import {
  Conflict,
  Forbidden,
  Invalid,
  IsoDate,
  NotFound,
  TaxProfiles,
  Unavailable,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";
import { makeTaxProfiles, TaxProfilesRepo } from "../../../src/modules/taxProfile";
import { WorkspacesRepo } from "../../../src/modules/workspaces/repo";
import { CoreStore, StoreUnavailable, UniqueViolation } from "../../../src/store/CoreStore";
import { MemoryTables } from "../../../src/store/tables";
import { TaxProfilesRepoMemory } from "../../../src/testing";
import { TestCore } from "../../../src/testing/TestCore";
import { TEST_NOW } from "../../helpers";
import { as, failure, historyOf, seed, USERS, W } from "../workspaces/harness";
import { ruleOf } from "./ruleOf";

const layer = TestCore({ users: USERS }).pipe(Layer.provideMerge(TestClock.layer()));

const scenario = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
  TestClock.setTime(TEST_NOW).pipe(
    Effect.andThen(effect),
    Effect.provide(layer),
    Effect.runPromise,
  );

const T = Effect.service(TaxProfiles);

const PROFILE: TaxProfile = {
  firstName: "Jana",
  lastName: "Nováková",
  birthNumber: "8551011234",
  spouse: { firstName: "Petr", lastName: "Novák", birthDate: IsoDate.make("1984-02-03") },
  children: [{ id: "c1", firstName: "Eva", lastName: "Nováková", birthNumber: "1452011234" }],
  years: {
    "2025": {
      spouseMonths: 12,
      spouseZtppMonths: 3,
      disability: "degree_1_2",
      disabilityMonths: 12,
      children: { c1: { order: 1, months: 12, ztppMonths: 2 } },
      deductions: { pensionCzk: 24000 },
    },
  },
};

const SECRETS = ["8551011234", "1452011234", "1984-02-03", "Nováková", "Petr", "24000"];

describe("TaxProfiles", () => {
  test("database failures cannot look like an unsaved profile or a successful save", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const repo = yield* TaxProfilesRepo;
        const fail = () => Effect.fail(StoreUnavailable.make({}));
        const reader = yield* makeTaxProfiles.pipe(
          Effect.provideService(TaxProfilesRepo, { ...repo, get: fail }),
        );
        const writer = yield* makeTaxProfiles.pipe(
          Effect.provideService(TaxProfilesRepo, { ...repo, save: fail }),
        );
        const read = yield* reader.get(owner).pipe(as(owner), failure);
        const write = yield* writer.save(owner, PROFILE, 0).pipe(as(owner), failure);
        expect(read).toEqual(Unavailable.make({ dependency: "database" }));
        expect(write).toEqual(Unavailable.make({ dependency: "database" }));
      }),
    ));

  test("a workspace lock outage prevents the first save", () =>
    scenario(
      Effect.gen(function* () {
        const { owner, workspaceId } = yield* seed();
        const workspaces = yield* WorkspacesRepo;
        const writer = yield* makeTaxProfiles.pipe(
          Effect.provideService(WorkspacesRepo, {
            ...workspaces,
            lockWorkspace: () => Effect.fail(StoreUnavailable.make({})),
          }),
        );
        const error = yield* writer.save(owner, PROFILE, 0).pipe(as(owner), failure);
        expect(error).toEqual(Unavailable.make({ dependency: "database" }));
        const repo = yield* TaxProfilesRepo;
        const stored = yield* repo.get(workspaceId);
        expect(stored).toBeNull();
      }),
    ));

  test("the memory repository propagates first insert outages", () =>
    scenario(
      Effect.gen(function* () {
        const { workspaceId } = yield* seed();
        const tables = yield* MemoryTables;
        const store = yield* CoreStore;
        const outage = StoreUnavailable.make({});
        const failing = Layer.succeed(MemoryTables, {
          collection: (def) => ({ ...tables.collection(def), insert: () => Effect.fail(outage) }),
        });
        const repo = yield* TaxProfilesRepo.pipe(
          Effect.provide(TaxProfilesRepoMemory.pipe(Layer.provide(failing), Layer.fresh)),
        );
        const error = yield* store
          .transaction(repo.save(workspaceId, PROFILE, 0, "2026-11-23T09:00:00.000Z"))
          .pipe(failure);
        expect(error).toEqual(outage);
        const stored = yield* repo.get(workspaceId);
        expect(stored).toBeNull();
      }),
    ));

  test("unexpected update failures preserve the original defect and profile", () =>
    scenario(
      Effect.gen(function* () {
        const { workspaceId } = yield* seed();
        const tables = yield* MemoryTables;
        const store = yield* CoreStore;
        const repo = yield* TaxProfilesRepo;
        const at = "2026-11-23T09:00:00.000Z";
        const before = yield* store.transaction(repo.save(workspaceId, PROFILE, 0, at));
        for (const error of [
          NotFound.make({ entity: "Workspace", id: workspaceId }),
          UniqueViolation.make({ collection: "workspace_tax_profiles", constraint: "unexpected" }),
        ]) {
          const failing = Layer.succeed(MemoryTables, {
            collection: (def) => ({ ...tables.collection(def), update: () => Effect.fail(error) }),
          });
          const writer = yield* TaxProfilesRepo.pipe(
            Effect.provide(TaxProfilesRepoMemory.pipe(Layer.provide(failing), Layer.fresh)),
          );
          const exit = yield* Effect.exit(store.transaction(writer.save(workspaceId, {}, 1, at)));
          const defect =
            Exit.isFailure(exit) && exit.cause.pipe(Cause.findDefect, Result.getOrUndefined);
          expect(defect).toBe(error);
          const stored = yield* repo.get(workspaceId);
          expect(stored).toEqual(before);
        }
      }),
    ));

  test("filing defaults omit private facts and require taxProfile.export", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const empty = yield* as(s.owner)(t.defaults(s.owner));
        expect(empty).toEqual({});
        const defaults = {
          officeCode: "451",
          workplaceCode: "2001",
          subjectType: "F",
          defaultExpenseMode: "actual",
        } as const;
        yield* as(s.owner)(t.save(s.owner, { ...PROFILE, ...defaults }, 0));
        const read = yield* as(s.accountant)(t.defaults(s.accountant));
        expect(read).toEqual(defaults);
        const denied = yield* t.defaults(s.member).pipe(as(s.member), failure);
        expect(denied).toMatchObject({
          _tag: "Forbidden",
        });
      }),
    ));

  test("an unsaved profile reads as revision 0 with no profile", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const view = yield* as(s.owner)(t.get(s.owner));
        expect(view).toEqual({ profile: null, revision: 0, updatedAt: null });
      }),
    ));

  test("first save at revision 0, later saves compare and set (C2)", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const first = yield* as(s.admin)(t.save(s.admin, PROFILE, 0));
        expect(first.revision).toBe(1);
        expect(first.profile).toEqual(PROFILE);
        expect(first.updatedAt).toBe("2026-11-23T09:00:00.000Z");
        const read = yield* as(s.owner)(t.get(s.owner));
        expect(read).toEqual(first);

        const replay = yield* t.save(s.admin, PROFILE, 0).pipe(as(s.admin), failure);
        expect(replay).toEqual(Conflict.make({ reason: "revision_changed", currentRevision: 1 }));
        const ahead = yield* t.save(s.admin, PROFILE, 5).pipe(as(s.admin), failure);
        expect(ahead).toEqual(Conflict.make({ reason: "revision_changed", currentRevision: 1 }));

        const second = yield* as(s.owner)(t.save(s.owner, { ...PROFILE, czNace: "620100" }, 1));
        expect(second.revision).toBe(2);
        expect(second.profile?.czNace).toBe("620100");
      }),
    ));

  test("a save on a workspace without a profile at a revision above 0 conflicts at 0", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const error = yield* t.save(s.owner, PROFILE, 1).pipe(as(s.owner), failure);
        expect(error).toEqual(Conflict.make({ reason: "revision_changed", currentRevision: 0 }));
      }),
    ));

  test("member and accountant can neither read nor save", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const denied = Forbidden.make({ action: "workspace.settings" });
        for (const caller of [s.member, s.accountant]) {
          const readError = yield* t.get(caller).pipe(as(caller), failure);
          expect(readError).toEqual(denied);
          const saveError = yield* t.save(caller, PROFILE, 0).pipe(as(caller), failure);
          expect(saveError).toEqual(denied);
        }
      }),
    ));

  test("a closed workspace rejects saves but still reads", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const ws = yield* W;
        const s = yield* seed();
        yield* as(s.owner)(t.save(s.owner, PROFILE, 0));
        yield* as(s.owner)(ws.close(s.owner, "Acme s.r.o."));
        const error = yield* t.save(s.owner, PROFILE, 1).pipe(as(s.owner), failure);
        expect(error).toEqual(Forbidden.make({ action: "workspace.settings" }));
        const view = yield* as(s.owner)(t.get(s.owner));
        expect(view.revision).toBe(1);
      }),
    ));

  test("contradicting facts are Invalid with field paths and store nothing", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const bad: TaxProfile = {
          children: [
            { id: "c1", firstName: "Eva", lastName: "Nováková" },
            {
              id: "c1",
              firstName: "Jan",
              lastName: "Novák",
              birthDate: IsoDate.make("2027-01-01"),
            },
          ],
          years: { "2025": { spouseMonths: 2, children: { c9: { order: 1, months: 1 } } } },
        };
        const error = yield* t.save(s.owner, bad, 0).pipe(as(s.owner), failure);
        expect(error._tag).toBe("Invalid");
        const issues = error._tag === "Invalid" ? error.issues : [];
        expect(EffectArray.map(issues, (i) => [i.path, ruleOf(i)])).toEqual([
          [["children", 0, "birthDate"], "birth_date_or_number_required"],
          [["children", 1, "id"], "child_id_duplicate"],
          [["children", 1, "birthDate"], "birth_date_in_future"],
          [["years", "2025", "children", "c9"], "child_unknown"],
          [["years", "2025", "spouseMonths"], "spouse_required"],
        ]);
        expect((yield* as(s.owner)(t.get(s.owner))).revision).toBe(0);
      }),
    ));

  test("malformed input fails decoding with its path", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const error = yield* t
          .save(s.owner, { ...PROFILE, birthNumber: "12-34" }, 0)
          .pipe(as(s.owner), failure);
        expect(error).toEqual(
          Invalid.make({ issues: [{ path: ["birthNumber"], code: "request.malformed" }] }),
        );
      }),
    ));

  test("audit names changed field paths and never their values", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        yield* as(s.owner)(t.save(s.owner, PROFILE, 0));
        const added: TaxChild = {
          id: "c2",
          firstName: "Jan",
          lastName: "Novák",
          birthDate: IsoDate.make("2020-05-05"),
        };
        const reordered: TaxProfile = {
          ...PROFILE,
          birthNumber: "8551019999",
          children: EffectArray.reverse([...(PROFILE.children ?? []), added]),
        };
        yield* as(s.owner)(t.save(s.owner, reordered, 1));
        yield* as(s.owner)(t.save(s.owner, reordered, 2));
        const all = yield* historyOf({ entity: "TaxProfile", id: s.workspaceId })(s.workspaceId);
        const entries = EffectArray.filter(all, (e) => e.action === "workspace.taxProfile.update");
        const paths = (i: number) => EffectArray.map(entries[i]?.changes ?? [], (c) => c.path);
        expect(EffectArray.map(entries, (e) => e.revision)).toEqual([1, 2]);
        expect(paths(0)).toEqual([
          "taxProfile.firstName",
          "taxProfile.lastName",
          "taxProfile.birthNumber",
          "taxProfile.spouse",
          "taxProfile.children",
          "taxProfile.years",
        ]);
        expect(paths(1)).toEqual(["taxProfile.birthNumber", "taxProfile.children.c2"]);
        expect(entries[1]?.subject).toEqual({ entity: "TaxProfile", id: s.workspaceId });
        const serialized = JSON.stringify(entries);
        for (const secret of [...SECRETS, "8551019999", "2020-05-05"]) {
          expect(serialized).not.toContain(secret);
        }
      }),
    ));

  test("a child's year entry names the year's fields, not the child", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        yield* as(s.owner)(t.save(s.owner, PROFILE, 0));
        const moved: TaxProfile = {
          ...PROFILE,
          years: {
            "2025": {
              ...PROFILE.years?.["2025"],
              children: { c1: { order: 2, months: 12, ztppMonths: 2 } },
            },
          },
        };
        yield* as(s.owner)(t.save(s.owner, moved, 1));
        const all = yield* historyOf({ entity: "TaxProfile", id: s.workspaceId })(s.workspaceId);
        const entries = EffectArray.filter(all, (e) => e.action === "workspace.taxProfile.update");
        expect(EffectArray.map(entries[1]?.changes ?? [], (c) => c.path)).toEqual([
          "taxProfile.years.2025.children.c1.order",
        ]);
      }),
    ));

  test("first and second children over 12 months a year are Invalid on the child that goes over", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const child = (id: string) => ({
          id,
          firstName: "Dítě",
          lastName: "Nováková",
          birthDate: IsoDate.make("2020-01-01"),
        });
        const error = yield* t
          .save(
            s.owner,
            {
              children: [child("a"), child("b"), child("c")],
              years: {
                "2025": {
                  children: {
                    a: { order: 1, months: 7 },
                    b: { order: 1, months: 6 },
                    c: { order: 2, months: 12 },
                  },
                },
              },
            },
            0,
          )
          .pipe(as(s.owner), failure);
        expect(error._tag).toBe("Invalid");
        const issues = error._tag === "Invalid" ? error.issues : [];
        expect(EffectArray.map(issues, (i) => [i.path, ruleOf(i)])).toEqual([
          [["years", "2025", "children", "b", "months"], "child_order_months_exceed"],
        ]);
      }),
    ));

  test("an id that names an Object member saves and is audited as itself", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const child = (id: string, firstName: string): TaxChild => ({
          id,
          firstName,
          lastName: "Nováková",
          birthDate: IsoDate.make("2020-01-01"),
        });
        // Typed apart: a literal under a `constructor` key takes Object's own member as its type.
        const entry: TaxChildYear = { order: 1, months: 12 };
        const withChildren = (children: ReadonlyArray<TaxChild>): TaxProfile => ({
          children,
          years: { "2025": { children: { constructor: entry } } },
        });
        yield* as(s.owner)(t.save(s.owner, withChildren([child("constructor", "Eva")]), 0));
        yield* as(s.owner)(
          t.save(s.owner, withChildren([child("constructor", "Ema"), child("toString", "Ola")]), 1),
        );
        const all = yield* historyOf({ entity: "TaxProfile", id: s.workspaceId })(s.workspaceId);
        const entries = EffectArray.filter(all, (e) => e.action === "workspace.taxProfile.update");
        expect(EffectArray.map(entries[0]?.changes ?? [], (c) => c.path)).toEqual([
          "taxProfile.children",
          "taxProfile.years",
        ]);
        expect(EffectArray.map(entries[1]?.changes ?? [], (c) => c.path)).toEqual([
          "taxProfile.children.constructor.firstName",
          "taxProfile.children.toString",
        ]);
      }),
    ));

  test("an id that names a prototype key is Invalid, not stored", () =>
    scenario(
      Effect.gen(function* () {
        const t = yield* T;
        const s = yield* seed();
        const error = yield* t
          .save(
            s.owner,
            JSON.parse(
              '{"children":[{"id":"__proto__","firstName":"Eva","lastName":"Nováková","birthDate":"2020-01-01"}]}',
            ),
            0,
          )
          .pipe(as(s.owner), failure);
        expect(error._tag).toBe("Invalid");
        expect((yield* as(s.owner)(t.get(s.owner))).revision).toBe(0);
      }),
    ));
});
