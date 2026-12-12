import { describe, expect, test } from "bun:test";
import { Forbidden, NotFound, Unavailable } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { makeWorkspaces, UserDirectory, WorkspacesRepo } from "../../../src/modules/workspaces";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { invitationHolder } from "../../helpers";
import {
  ADMIN,
  accountOf,
  as,
  failure,
  historyOf,
  lastToken,
  MEMBER,
  OUTSIDER,
  OWNER,
  scenario,
  scoped,
  seed,
  W,
} from "./harness";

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

const outsider = accountOf(OUTSIDER);
const email = "outsider@example.cz";

describe("workspace membership failures", () => {
  test("member and invitation lists fail when directory names are unavailable", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        yield* ws.invite(owner, email, "member").pipe(as(owner));
        const directory = yield* UserDirectory;
        const broken = yield* makeWorkspaces.pipe(
          Effect.provideService(UserDirectory, { ...directory, lookup: down }),
        );
        const members = yield* broken.members(owner).pipe(as(owner), failure);
        const invitations = yield* broken.invitations(owner).pipe(as(owner), failure);
        expect(members).toEqual(database);
        expect(invitations).toEqual(database);
        const restricted = scoped(["contacts:read"])(owner);
        const denied = yield* ws.members(restricted).pipe(as(restricted), failure);
        expect(denied).toEqual(Forbidden.make({ action: "member.read" }));
      }),
    ));

  test("failed audit writes roll back role changes, departures and ownership transfers", () =>
    scenario(
      Effect.gen(function* () {
        const { owner, member } = yield* seed();
        const ws = yield* W;
        const before = yield* ws.members(owner).pipe(as(owner));
        const broken = yield* withAuditOutage;
        const role = yield* broken.setRole(owner, MEMBER, "accountant").pipe(as(owner), failure);
        const leave = yield* broken.leave(member).pipe(as(member), failure);
        const transfer = yield* broken.transferOwnership(owner, ADMIN).pipe(as(owner), failure);
        expect(role).toEqual(database);
        expect(leave).toEqual(database);
        expect(transfer).toEqual(database);
        const after = yield* ws.members(owner).pipe(as(owner));
        expect(after).toEqual(before);
      }),
    ));

  test("a transfer retry must verify the previous owner in audit history", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        yield* ws.transferOwnership(owner, ADMIN).pipe(as(owner));
        const store = yield* CoreStore;
        const broken = yield* makeWorkspaces.pipe(
          Effect.provideService(CoreStore, { ...store, audit: { ...store.audit, history: down } }),
        );
        const retry = yield* broken.transferOwnership(owner, ADMIN).pipe(as(owner), failure);
        expect(retry).toEqual(database);
        yield* ws.transferOwnership(owner, ADMIN).pipe(as(owner));
      }),
    ));
});

describe("workspace invitation failures", () => {
  test("a workspace closed after preflight rejects the invitation under lock", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const repo = yield* WorkspacesRepo;
        const broken = yield* withRepo({
          lockWorkspace: (id) =>
            repo.lockWorkspace(id).pipe(Effect.map((row) => ({ ...row, closed: true }))),
        });
        const error = yield* broken.invite(owner, email, "member").pipe(as(owner), failure);
        expect(error).toEqual(Forbidden.make({ action: "member.invite" }));
        const pending = yield* broken.invitations(owner).pipe(as(owner));
        expect(pending).toEqual([]);
      }),
    ));

  test("participant lookup and invitation insert outages leave no pending invitation", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        for (const overrides of [{ listMembers: down }, { insertInvitation: down }]) {
          const broken = yield* withRepo(overrides);
          const error = yield* broken.invite(owner, email, "member").pipe(as(owner), failure);
          expect(error).toEqual(database);
          const pending = yield* ws.invitations(owner).pipe(as(owner));
          expect(pending).toEqual([]);
        }
      }),
    ));

  test("resend distinguishes missing invitations from a lock outage and revoke fails closed", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        const { id } = yield* ws.invite(owner, email, "member").pipe(as(owner));
        const broken = yield* withRepo({ lockInvitation: down });
        const resend = yield* broken.resendInvitation(owner, id).pipe(as(owner), failure);
        const revoke = yield* broken.revokeInvitation(owner, id).pipe(as(owner), failure);
        expect(resend).toEqual(database);
        expect(revoke).toEqual(database);
        const missing = NotFound.make({ entity: "Invitation", id });
        const gone = yield* withRepo({ lockInvitation: () => Effect.fail(missing) });
        const error = yield* gone.resendInvitation(owner, id).pipe(as(owner), failure);
        expect(error).toEqual(missing);
        const pending = yield* ws.invitations(owner).pipe(as(owner));
        expect(pending).toMatchObject([{ id, status: "pending" }]);
      }),
    ));

  test("token lookup and membership insert outages leave the invitation usable", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        yield* ws.invite(owner, email, "member").pipe(as(owner));
        const token = yield* lastToken;
        const holder = invitationHolder(token);
        const lookup = yield* withRepo({ findInvitationByTokenHash: down });
        const peek = yield* lookup.peekInvitation(holder).pipe(as(holder), failure);
        expect(peek).toEqual(database);
        const insert = yield* withRepo({ insertMembership: down });
        const accept = yield* insert.acceptInvitation(outsider, token).pipe(as(outsider), failure);
        expect(accept).toEqual(database);
        const joined = yield* ws.acceptInvitation(outsider, token).pipe(as(outsider));
        expect(joined.role).toBe("member");
      }),
    ));

  test("a resend between token lookup and locking invalidates the old token", () =>
    scenario(
      Effect.gen(function* () {
        const { owner, workspaceId } = yield* seed();
        const ws = yield* W;
        const { id } = yield* ws.invite(owner, email, "member").pipe(as(owner));
        const first = yield* lastToken;
        const repo = yield* WorkspacesRepo;
        const stale = yield* repo.findPendingInvitation(workspaceId, email);
        yield* TestClock.adjust("2 minutes");
        yield* ws.resendInvitation(owner, id).pipe(as(owner));
        const second = yield* lastToken;
        expect(second).not.toBe(first);
        const racing = yield* withRepo({ findInvitationByTokenHash: () => Effect.succeed(stale) });
        const error = yield* racing.acceptInvitation(outsider, first).pipe(as(outsider), failure);
        expect(error).toEqual(NotFound.make({ entity: "Invitation", id: "token" }));
        yield* ws.acceptInvitation(outsider, second).pipe(as(outsider));
      }),
    ));
});
