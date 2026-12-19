import { describe, expect, test } from "bun:test";
import {
  BankAccountInput,
  Conflict,
  CurrencyCode,
  Forbidden,
  Invalid,
  IssuingEntityPatch,
  NotFound,
  RequestKey,
  Unavailable,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { makeWorkspaces, UserDirectory, WorkspacesRepo } from "../../../src/modules/workspaces";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { MemoryTables } from "../../../src/store/tables";
import { BankAccountReferencesFake } from "../../../src/testing";
import { invitationHolder } from "../../helpers";
import {
  ADMIN,
  accountOf,
  as,
  bankAccountView,
  failure,
  historyOf,
  ICO,
  lastToken,
  MEMBER,
  OUTSIDER,
  OWNER,
  scenario,
  scoped,
  seed,
  W,
  workspaceView,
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

  test("a keyed transfer retry fails unavailable when the request log is down", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        const key = RequestKey.make("transfer-outage-1");
        yield* ws.transferOwnership(owner, ADMIN, { requestKey: key }).pipe(as(owner));
        const store = yield* CoreStore;
        const broken = yield* makeWorkspaces.pipe(
          Effect.provideService(CoreStore, {
            ...store,
            requestLog: { ...store.requestLog, claim: down },
          }),
        );
        const retry = yield* broken
          .transferOwnership(owner, ADMIN, { requestKey: key })
          .pipe(as(owner), failure);
        expect(retry).toEqual(database);
        yield* ws.transferOwnership(owner, ADMIN, { requestKey: key }).pipe(as(owner));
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

describe("workspace settings failures", () => {
  test("a registry-backed creation stops on a request key mismatch or a transient claim outage", () =>
    scenario(
      Effect.gen(function* () {
        const ws = yield* W;
        const opts = { requestKey: RequestKey.make("registry-create") };
        yield* ws.create(account, { name: "Acme" }, opts).pipe(as(account));
        const store = yield* CoreStore;
        const lookups = yield* Ref.make<ReadonlyArray<RequestKey>>([]);
        const claims = yield* Ref.make<ReadonlyArray<RequestKey>>([]);
        const fresh = RequestKey.make("new-key");
        const guarded = yield* makeWorkspaces.pipe(
          Effect.provideService(CoreStore, {
            ...store,
            requestLog: {
              ...store.requestLog,
              lookup: (scope, key, now) =>
                Ref.update(lookups, (keys) => [...keys, key]).pipe(
                  Effect.andThen(store.requestLog.lookup(scope, key, now)),
                ),
              claim: (scope, key, now) =>
                Effect.gen(function* () {
                  const previous = yield* Ref.getAndUpdate(claims, (keys) => [...keys, key]);
                  if (key === fresh && !previous.includes(key)) return yield* down();
                  return yield* store.requestLog.claim(scope, key, now);
                }),
            },
          }),
        );
        const mismatch = yield* guarded
          .create(account, { ico: ICO }, opts)
          .pipe(as(account), failure);
        expect(mismatch).toEqual(Conflict.make({ reason: "idempotency_mismatch" }));
        const outage = yield* guarded
          .create(account, { ico: ICO }, { requestKey: fresh })
          .pipe(as(account), failure);
        expect(outage).toEqual(database);
        const seenLookups = yield* Ref.get(lookups);
        const seenClaims = yield* Ref.get(claims);
        expect(seenLookups).toEqual([opts.requestKey, fresh]);
        expect(seenClaims).toEqual([fresh]);
        const mine = yield* ws.listMine(account).pipe(as(account));
        expect(mine).toMatchObject([{ name: "Acme" }]);
      }),
    ));

  test("issuing entity updates propagate lock and write outages", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const patch = IssuingEntityPatch.make({ name: "New issuer" });
        for (const overrides of [{ lockWorkspace: down }, { updateWorkspace: down }]) {
          const broken = yield* withRepo(overrides);
          const error = yield* broken.updateIssuingEntity(owner, patch, 1).pipe(as(owner), failure);
          expect(error).toEqual(database);
        }
      }),
    ));

  test("slug lookup, write and audit outages leave settings and aliases unchanged", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        const repo = yield* WorkspacesRepo;
        const before = yield* ws.current(owner).pipe(as(owner), Effect.flatMap(workspaceView));
        const patch = { slug: WorkspaceSlug.make("new-slug") };
        const lookup = yield* withRepo({ findWorkspaceBySlug: down });
        const write = yield* withRepo({ updateWorkspace: down });
        const audit = yield* withAuditOutage;
        for (const broken of [lookup, write, audit]) {
          const error = yield* broken
            .updateSettings(owner, patch, before.revision)
            .pipe(as(owner), failure);
          expect(error).toEqual(database);
          const current = yield* ws.current(owner).pipe(as(owner));
          const alias = yield* repo.findSlugAlias(before.slug);
          expect(current).toEqual(before);
          expect(alias).toEqual(Option.none());
        }
        const saved = yield* ws
          .updateSettings(owner, patch, before.revision)
          .pipe(as(owner), Effect.flatMap(workspaceView));
        expect(saved.slug).toBe(patch.slug);
      }),
    ));

  test("a revision conflict at write time preserves the latest revision", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const conflict = Conflict.make({ reason: "revision_changed", currentRevision: 2 });
        const broken = yield* withRepo({ updateWorkspace: () => Effect.fail(conflict) });
        const error = yield* broken
          .updateSettings(owner, { name: "Renamed" }, 1)
          .pipe(as(owner), failure);
        expect(error).toEqual(conflict);
      }),
    ));

  test("a competing workspace taking the slug after lookup returns the slug issue", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        const slug = WorkspaceSlug.make("competing");
        const repo = yield* WorkspacesRepo;
        const stale = yield* repo.findWorkspaceBySlug(slug);
        yield* ws.create(account, { name: "Competing", slug }).pipe(as(account));
        const racing = yield* withRepo({ findWorkspaceBySlug: () => Effect.succeed(stale) });
        const error = yield* racing.updateSettings(owner, { slug }, 1).pipe(as(owner), failure);
        expect(error).toEqual(
          Invalid.make({ issues: [{ path: ["slug"], code: "workspace.slug_taken" }] }),
        );
        const current = yield* ws.current(owner).pipe(as(owner), Effect.flatMap(workspaceView));
        expect(current.revision).toBe(1);
        expect(current.slug).not.toBe(slug);
      }),
    ));
});

const primary = { iban: "CZ6508000000192000145399", currency: CurrencyCode.make("CZK") } as const;
const alternate = { iban: "CZ6907101781240000004159", currency: CurrencyCode.make("CZK") } as const;

const bankSetup = Effect.gen(function* () {
  const { owner, workspaceId } = yield* seed();
  const ws = yield* W;
  const save = (input: typeof primary | typeof alternate) =>
    ws
      .saveBankAccount(owner, BankAccountInput.make(input))
      .pipe(as(owner), Effect.flatMap(bankAccountView));
  const first = yield* save(primary);
  return { owner, workspaceId, ws, first, save };
});

describe("workspace bank account failures", () => {
  test("a closed workspace rejects saves under lock and forbids removal", () =>
    scenario(
      Effect.gen(function* () {
        const { owner, first } = yield* bankSetup;
        const repo = yield* WorkspacesRepo;
        const closed = yield* withRepo({
          lockWorkspace: (id) =>
            repo.lockWorkspace(id).pipe(Effect.map((row) => ({ ...row, closed: true }))),
        });
        const save = yield* closed
          .saveBankAccount(owner, BankAccountInput.make(alternate))
          .pipe(as(owner), failure);
        const remove = yield* closed
          .removeBankAccount(owner, first.id, undefined, first.revision)
          .pipe(as(owner), failure);
        expect(save).toEqual(Forbidden.make({ action: "workspace.settings" }));
        expect(remove).toEqual(Forbidden.make({ action: "workspace.settings" }));
      }),
    ));

  test("failed locking, insertion or default updates leave no new account", () =>
    scenario(
      Effect.gen(function* () {
        const { owner } = yield* seed();
        const ws = yield* W;
        const before = yield* ws.current(owner).pipe(as(owner));
        for (const overrides of [
          { lockWorkspace: down },
          { insertBankAccount: down },
          { updateWorkspace: down },
        ]) {
          const broken = yield* withRepo(overrides);
          const error = yield* broken
            .saveBankAccount(owner, BankAccountInput.make(primary))
            .pipe(as(owner), failure);
          expect(error).toEqual(database);
          const current = yield* ws.current(owner).pipe(as(owner));
          expect(current).toEqual(before);
        }
      }),
    ));

  test("a failed currency change restores the original currency and default", () =>
    scenario(
      Effect.gen(function* () {
        const { owner, ws, first } = yield* bankSetup;
        const repo = yield* WorkspacesRepo;
        const before = yield* ws.current(owner).pipe(as(owner));
        const change = {
          ...primary,
          id: first.id,
          expectedRevision: first.revision,
          currency: CurrencyCode.make("EUR"),
        };
        // The currency check reads the old row and default selection reads the saved row.
        const failWhileCurrencyIs = (currency: "CZK" | "EUR") =>
          withRepo({
            listBankAccounts: (id) =>
              repo
                .listBankAccounts(id)
                .pipe(
                  Effect.filterOrElse(
                    (rows) => !EffectArray.some(rows, (row) => row.currency === currency),
                    down,
                  ),
                ),
          });
        const lock = yield* withRepo({ lockBankAccount: down });
        const beforeWrite = yield* failWhileCurrencyIs("CZK");
        const afterWrite = yield* failWhileCurrencyIs("EUR");
        for (const broken of [lock, beforeWrite, afterWrite]) {
          const error = yield* broken.saveBankAccount(owner, change).pipe(as(owner), failure);
          expect(error).toEqual(database);
          const current = yield* ws.current(owner).pipe(as(owner));
          expect(current).toEqual(before);
        }
        const updated = yield* ws
          .saveBankAccount(owner, change)
          .pipe(as(owner), Effect.flatMap(bankAccountView));
        expect(updated).toMatchObject({ currency: "EUR", isDefault: true });
      }),
    ));

  test("failed replacement lookup or reference reassignment preserves both accounts and usage counts", () =>
    scenario(
      Effect.gen(function* () {
        const { owner, workspaceId, ws, first, save } = yield* bankSetup;
        const second = yield* save(alternate);
        const refs = yield* BankAccountReferencesFake;
        yield* refs.set(workspaceId, first.id, 2);
        const before = yield* ws.current(owner).pipe(as(owner));
        const lookup = yield* withRepo({ getBankAccount: down });
        const tables = yield* MemoryTables;
        // Reassignment writes the destination before clearing the existing source.
        const failing = Layer.succeed(MemoryTables, {
          collection: (def) => ({ ...tables.collection(def), update: down }),
        });
        const reassign = yield* makeWorkspaces.pipe(
          Effect.provide(BankAccountReferencesFake.layer.pipe(Layer.provide(failing), Layer.fresh)),
        );
        for (const broken of [lookup, reassign]) {
          const error = yield* broken
            .removeBankAccount(owner, first.id, second.id, first.revision)
            .pipe(as(owner), failure);
          expect(error).toEqual(database);
          const current = yield* ws.current(owner).pipe(as(owner));
          const source = yield* refs.get(workspaceId, first.id);
          const destination = yield* refs.get(workspaceId, second.id);
          expect(current).toEqual(before);
          expect(source).toBe(2);
          expect(destination).toBe(0);
        }
      }),
    ));

  test("reference table outages cannot look like zero uses or successful writes", () =>
    scenario(
      Effect.gen(function* () {
        const { workspaceId, first } = yield* bankSetup;
        const tables = yield* MemoryTables;
        const failing = Layer.succeed(MemoryTables, {
          collection: (def) => ({ ...tables.collection(def), find: down }),
        });
        const refs = yield* BankAccountReferencesFake.pipe(
          Effect.provide(BankAccountReferencesFake.layer.pipe(Layer.provide(failing), Layer.fresh)),
        );
        const read = yield* failure(refs.get(workspaceId, first.id));
        const write = yield* failure(refs.set(workspaceId, first.id, 2));
        expect(read).toEqual(StoreUnavailable.make({}));
        expect(write).toEqual(StoreUnavailable.make({}));
      }),
    ));
});
