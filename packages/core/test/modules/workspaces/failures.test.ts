import { describe, expect, test } from "bun:test";
import { Forbidden, Unavailable } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import { makeWorkspaces, WorkspacesRepo } from "../../../src/modules/workspaces";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { accountOf, as, failure, historyOf, OWNER, scenario, seed, W } from "./harness";

const down = () => Effect.fail(StoreUnavailable.make({}));
const database = Unavailable.make({ dependency: "database" });
const account = accountOf(OWNER);

const withRepo = (overrides: Partial<WorkspacesRepo["Service"]>) =>
  WorkspacesRepo.use((repo) =>
    makeWorkspaces.pipe(Effect.provideService(WorkspacesRepo, { ...repo, ...overrides })),
  );

const withAuditOutage = CoreStore.use((store) =>
  makeWorkspaces.pipe(
    Effect.provideService(CoreStore, { ...store, audit: { ...store.audit, append: down } }),
  ),
);

describe("workspace creation and access failures", () => {
  test("a failed slug lookup or insert cannot create a workspace under another slug", () =>
    scenario(
      Effect.gen(function* () {
        const repo = yield* WorkspacesRepo;
        const lookup = yield* withRepo({
          findWorkspaceBySlug: (slug) =>
            slug === "acme" ? down() : repo.findWorkspaceBySlug(slug),
        });
        const insert = yield* withRepo({ insertWorkspace: down });
        const ws = yield* W;
        for (const broken of [lookup, insert]) {
          const error = yield* broken.create(account, { name: "Acme" }).pipe(as(account), failure);
          expect(error).toEqual(database);
          const mine = yield* ws.listMine(account).pipe(as(account));
          expect(mine).toEqual([]);
        }
      }),
    ));

  test("an audit outage rolls back creation and leaves the original slug available", () =>
    scenario(
      Effect.gen(function* () {
        const broken = yield* withAuditOutage;
        const error = yield* broken.create(account, { name: "Acme" }).pipe(as(account), failure);
        expect(error).toEqual(database);
        const ws = yield* W;
        const mine = yield* ws.listMine(account).pipe(as(account));
        expect(mine).toEqual([]);
        yield* ws.create(account, { name: "Acme" }).pipe(as(account));
        const after = yield* ws.listMine(account).pipe(as(account));
        expect(after).toMatchObject([{ slug: "acme", role: "owner" }]);
      }),
    ));

  test("listing workspaces distinguishes forbidden and failed reads from an empty list", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        const denied = yield* ws.listMine(owner).pipe(as(owner), failure);
        expect(denied).toEqual(Forbidden.make({ action: "workspace.listMine" }));
        const broken = yield* withRepo({ listMembershipsOfUser: down });
        const error = yield* broken.listMine(account).pipe(as(account), failure);
        expect(error).toEqual(database);
      }),
    ));

  test("the current workspace cannot be returned without its bank accounts", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* withRepo({ listBankAccounts: down });
        const error = yield* ws.current(owner).pipe(as(owner), failure);
        expect(error).toEqual(database);
      }),
    ));

  test("an invitation fails when the stored role cannot be rechecked", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* withRepo({ findMembership: down });
        const error = yield* ws.invite(owner, "new@example.cz", "member").pipe(as(owner), failure);
        expect(error).toEqual(database);
      }),
    ));

  test("an access hook fails when its audit entry cannot be appended", () =>
    scenario(
      Effect.gen(function* () {
        const { owner, workspaceId } = yield* seed();
        const broken = yield* withAuditOutage;
        const event = {
          action: "apiKey.create",
          subject: { entity: "ApiKey", id: "cred-9", name: "CI" },
        } as const;
        const error = yield* broken.recordAccessEvent(owner, event).pipe(as(owner), failure);
        expect(error).toEqual(database);
        const entries = yield* historyOf({ entity: "ApiKey", id: event.subject.id })(workspaceId);
        expect(entries).toEqual([]);
      }),
    ));
});
