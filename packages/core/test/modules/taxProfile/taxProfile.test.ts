import { describe, expect, test } from "bun:test";
import type { TaxChild, TaxProfile } from "@kvitbit/domain/contract";
import { Conflict, Forbidden, Invalid, IsoDate, TaxProfiles } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { TestCore } from "../../../src/testing/TestCore";
import { TEST_NOW } from "../../helpers";
import { as, failure, history, seed, USERS, W } from "../workspaces/harness";
import { ruleOf } from "./ruleOf";

const layer = TestCore({ users: USERS }).pipe(Layer.provideMerge(TestClock.layer()));

const scenario = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
  Effect.runPromise(
    Effect.andThen(TestClock.setTime(TEST_NOW), effect).pipe(Effect.provide(layer)),
  );

const T = Effect.service(TaxProfiles);

const PROFILE: TaxProfile = {
  firstName: "Jana",
  lastName: "Nováková",
  birthNumber: "8551011234",
  disability: "degree_1_2",
  spouse: { firstName: "Petr", lastName: "Novák", birthDate: IsoDate.make("1984-02-03") },
  children: [
    { id: "c1", order: 1, firstName: "Eva", lastName: "Nováková", birthNumber: "1452011234" },
  ],
  years: {
    "2025": {
      spouseMonths: 12,
      spouseZtppMonths: 3,
      disabilityMonths: 12,
      children: { c1: { months: 12, ztppMonths: 2 } },
      deductions: { pensionCzk: 24000 },
    },
  },
};

const SECRETS = ["8551011234", "1452011234", "1984-02-03", "Nováková", "Petr", "24000"];

describe("TaxProfiles", () => {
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
            { id: "c1", order: 1, firstName: "Eva", lastName: "Nováková" },
            {
              id: "c1",
              order: 2,
              firstName: "Jan",
              lastName: "Novák",
              birthDate: IsoDate.make("2027-01-01"),
            },
          ],
          years: { "2025": { spouseMonths: 2, children: { c9: { months: 1 } } } },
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
          order: 2,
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
        const all = yield* history(s.workspaceId);
        const entries = EffectArray.filter(all, (e) => e.action === "workspace.taxProfile.update");
        const paths = (i: number) => EffectArray.map(entries[i]?.changes ?? [], (c) => c.path);
        expect(EffectArray.map(entries, (e) => e.revision)).toEqual([1, 2]);
        expect(paths(0)).toEqual([
          "taxProfile.firstName",
          "taxProfile.lastName",
          "taxProfile.birthNumber",
          "taxProfile.disability",
          "taxProfile.spouse",
          "taxProfile.children",
          "taxProfile.years",
        ]);
        expect(paths(1)).toEqual(["taxProfile.birthNumber", "taxProfile.children.c2"]);
        expect(entries[1]?.subject).toEqual({ entity: "Workspace", id: s.workspaceId });
        const serialized = JSON.stringify(entries);
        for (const secret of [...SECRETS, "8551019999", "2020-05-05"]) {
          expect(serialized).not.toContain(secret);
        }
      }),
    ));
});
