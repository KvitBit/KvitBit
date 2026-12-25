/**
 * Workspace membership and invitation operations: listing, inviting, resending, revoking,
 * peeking, accepting, role changes, leaving, and ownership transfer.
 */

import type {
  AccountCaller,
  Caller,
  InvitationId,
  InvitationPeek,
  InvitationView,
  MemberCaller,
  MemberView,
  OnClaimError,
  RequestOptions,
  Role,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  Conflict,
  Forbidden,
  InvitationId as InvitationIdSchema,
  InvitationView as InvitationViewSchema,
  NotFound,
  Role as RoleSchema,
  UserId as UserIdSchema,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";
import { can } from "../../policy/can";
import { checkMembershipChange } from "../../policy/membership";
import { authorize, authorizeInWorkspace } from "../../policy/Policy";
import { sha256Hex } from "../../shared/hash";
import { withIdempotency } from "../../shared/idempotency";
import { newId } from "../../shared/ids";
import type { InvitationRow } from "./model";
import {
  INVITATION_LIST_EXPIRED_MILLIS,
  INVITATION_TTL_MILLIS,
  invalid,
  isValidEmail,
  nowIso,
  RESEND_COOLDOWN_MILLIS,
  storeOnly,
} from "./rules";
import {
  audit,
  memberCaller,
  memberWorkspace,
  names,
  preflight,
  recheck,
  requireOpen,
  type WorkspaceServices,
  type WorkspacesImpl,
} from "./support";

const InvitePayload = Schema.Struct({ email: Schema.String, role: RoleSchema });

const invitationStatus = (row: InvitationRow, now: string): InvitationView["status"] =>
  row.status === "pending" && row.expiresAt <= now ? "expired" : row.status;

const notPending = () =>
  Conflict.make({ reason: "illegal_transition", detail: "invitation.not_pending" });

const invitationView = (row: InvitationRow, inviterName: string, now: string): InvitationView => ({
  id: row.id,
  email: row.email,
  role: row.role,
  status: invitationStatus(row, now),
  invitedBy: { userId: row.invitedBy, name: inviterName },
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
});

/**
 * J1: records the successful start of `row`'s epoch. The epoch guard keeps a late start from
 * stamping a newer resend. An unstamped epoch is restarted by reconciliation (idempotent per
 * epoch), so a failed stamp is only logged.
 */
const stampStarted = (
  services: Pick<WorkspaceServices, "repo" | "store" | "context">,
  row: InvitationRow,
) =>
  Effect.provideContext(
    services.store.transaction(
      Effect.gen(function* () {
        const current = yield* services.repo.lockInvitation(row.workspaceId, row.id);
        if (current.sendEpoch !== row.sendEpoch || current.workflowStartedAt !== null) return;
        yield* services.repo.updateInvitation(
          { ...current, workflowStartedAt: yield* nowIso },
          current.revision,
        );
      }),
    ),
    services.context,
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("invitation workflow start not recorded", cause),
    ),
  );

/** Starts the invitation email for `row`'s current epoch once the transaction commits. */
const sendAfterCommit = (
  services: Pick<WorkspaceServices, "repo" | "delivery" | "store" | "context">,
  row: InvitationRow,
) =>
  services.store.afterCommit(
    Effect.andThen(
      services.delivery.start({
        workspaceId: row.workspaceId,
        invitationId: row.id,
        epoch: row.sendEpoch,
      }),
      stampStarted(services, row),
    ),
  );

const tokenHashOf = (
  services: Pick<WorkspaceServices, "tokens">,
  invitationId: InvitationId,
  epoch: number,
) => Effect.flatMap(services.tokens.token(invitationId, epoch), sha256Hex);

const findByToken = Effect.fn("findByToken")(function* (
  services: Pick<WorkspaceServices, "repo">,
  token: string,
) {
  const tokenHash = yield* sha256Hex(token);
  const found = yield* services.repo.findInvitationByTokenHash(tokenHash);
  if (Option.isNone(found)) return yield* NotFound.make({ entity: "Invitation", id: tokenHash });
  return found.value;
});

/** Owner/admin gate for invitations to the `admin` role (R1c). */
const manageAdminsFor = Effect.fnUntraced(function* (caller: Caller, role: InvitationRow["role"]) {
  if (role === "admin" && !can(caller, "member.manageAdmins")) {
    return yield* Forbidden.make({ action: "member.manageAdmins" });
  }
});

const checkInvitationAcceptance = Effect.fnUntraced(function* (
  caller: AccountCaller,
  invitation: InvitationRow,
  tokenHash: InvitationRow["tokenHash"],
  now: string,
) {
  if (invitation.tokenHash !== tokenHash) {
    return yield* NotFound.make({ entity: "Invitation", id: "token" });
  }
  if (invitationStatus(invitation, now) !== "pending") return yield* notPending();
  if (invitation.emailLower !== EffectString.toLowerCase(EffectString.trim(caller.email))) {
    return yield* Forbidden.make({ action: "invitation.accept" });
  }
});

const joinInvitedWorkspace = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  caller: AccountCaller,
  workspaceId: WorkspaceId,
  invitedRole: Role,
  now: string,
) {
  const existing = yield* services.repo.findMembership(workspaceId, caller.userId);
  const role: Role = Option.isSome(existing) ? existing.value.role : invitedRole;
  if (Option.isNone(existing)) {
    // A removed membership is reactivated: the unique index is per (workspace, user).
    const removed = yield* services.repo.findMembershipRecord(workspaceId, caller.userId);
    if (Option.isSome(removed)) {
      yield* storeOnly(
        services.repo.updateMembership(
          { ...removed.value, role, joinedAt: now, removedAt: null },
          removed.value.revision,
        ),
      );
    } else {
      yield* storeOnly(
        services.repo.insertMembership({
          id: yield* newId(),
          workspaceId,
          revision: 1,
          userId: caller.userId,
          role,
          joinedAt: now,
          removedAt: null,
        }),
      );
    }
  }
  return { role, wasMember: Option.isSome(existing) };
});

export const acceptInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store" | "alerts">,
  ...[caller, token]: Parameters<WorkspacesImpl["acceptInvitation"]>
) {
  yield* authorize(caller, "invitation.accept");
  if (caller._tag !== "Account") return yield* Forbidden.make({ action: "invitation.accept" });
  return yield* services.store.transaction(
    Effect.gen(function* () {
      const found = yield* findByToken(services, token);
      // Lock order everywhere: workspace, then invitation (resend and revoke do the same).
      const workspace = yield* storeOnly(services.repo.lockWorkspace(found.workspaceId));
      yield* requireOpen(workspace, "invitation.accept");
      const invitation = yield* services.repo.lockInvitation(found.workspaceId, found.id);
      const now = yield* nowIso;
      yield* checkInvitationAcceptance(caller, invitation, found.tokenHash, now);
      const { role, wasMember } = yield* joinInvitedWorkspace(
        services,
        caller,
        workspace.id,
        invitation.role,
        now,
      );
      yield* storeOnly(
        services.repo.updateInvitation(
          { ...invitation, status: "accepted", acceptedBy: caller.userId },
          invitation.revision,
        ),
      );
      yield* audit(
        caller,
        workspace.id,
        "invitation.accept",
        workspace.revision,
        [
          {
            path: `invitations.${invitation.id}.status`,
            before: "pending",
            after: "accepted",
          },
          ...(wasMember ? [] : [{ path: `members.${caller.userId}`, before: null, after: role }]),
        ],
        {
          actor: {
            _tag: "Member",
            userId: caller.userId,
            channel: caller.channel,
            client: null,
          },
        },
      );
      if (!wasMember) {
        yield* services.alerts.emit({
          workspaceId: workspace.id,
          params: { topic: "member.joined", version: 1, userId: caller.userId, role },
          actorUserId: caller.userId,
          resource: { type: "Member", id: caller.userId },
          dedupeKey: `member.joined:${invitation.id}`,
        });
      }
      return memberCaller({
        userId: caller.userId,
        workspaceId: workspace.id,
        role,
        scopes: "all",
        locale: caller.locale,
        channel: caller.channel,
        client: null,
      });
    }),
  );
});

export const peekInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "directory">,
  ...[caller]: Parameters<WorkspacesImpl["peekInvitation"]>
) {
  // The invitation page sees only NotFound, whoever asks.
  yield* Effect.catch(authorize(caller, "invitation.peek"), (error) =>
    Effect.logDebug("Invitation peek refused", error).pipe(
      Effect.andThen(Effect.fail(NotFound.make({ entity: "Invitation", id: "token" }))),
    ),
  );
  if (caller._tag !== "InvitationHolder") {
    return yield* NotFound.make({ entity: "Invitation", id: "token" });
  }
  const invitation = yield* findByToken(services, caller.token);
  const workspace = yield* storeOnly(services.repo.getWorkspace(invitation.workspaceId));
  const inviter = (yield* names(services, [invitation.invitedBy])).get(invitation.invitedBy);
  const at = yield* nowIso;
  const peek: InvitationPeek = {
    workspaceName: workspace.name,
    inviterName: inviter?.name ?? "",
    role: invitation.role,
    email: invitation.email,
    status: invitationStatus(invitation, at),
    expiresAt: invitation.expiresAt,
  };
  return peek;
});

export const members = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "directory">,
  ...[caller]: Parameters<WorkspacesImpl["members"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "member.read");
  const rows = yield* services.repo.listMembers(workspaceId);
  const users = yield* names(
    services,
    EffectArray.map(rows, (m) => m.userId),
  );
  return EffectArray.map(
    rows,
    (m): MemberView => ({
      userId: m.userId,
      name: users.get(m.userId)?.name ?? "",
      email: users.get(m.userId)?.email ?? "",
      role: m.role,
      joinedAt: m.joinedAt,
    }),
  );
});

const INVITATION_STATUS_PRIORITY = {
  expired: 0,
  revoked: 1,
  accepted: 2,
  pending: 3,
} as const;

const isNewerInvitation = (candidate: InvitationRow, current: InvitationRow): boolean => {
  if (candidate.createdAt !== current.createdAt) return candidate.createdAt > current.createdAt;
  if (candidate.expiresAt !== current.expiresAt) return candidate.expiresAt > current.expiresAt;
  if (candidate.status !== current.status) {
    return (
      INVITATION_STATUS_PRIORITY[candidate.status] > INVITATION_STATUS_PRIORITY[current.status]
    );
  }
  return candidate.id > current.id;
};

/** Keep only the latest invitation per email so superseded expired rows never duplicate or linger. */
const latestInvitationsByEmail = (
  rows: ReadonlyArray<InvitationRow>,
): ReadonlyMap<string, InvitationRow> => {
  const latest = new Map<string, InvitationRow>();
  for (const row of rows) {
    const current = latest.get(row.emailLower);
    if (current === undefined || isNewerInvitation(row, current)) latest.set(row.emailLower, row);
  }
  return latest;
};

export const invitations = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "directory">,
  ...[caller]: Parameters<WorkspacesImpl["invitations"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "invitation.read");
  const now = yield* nowIso;
  const cutoff = DateTime.makeUnsafe(now).pipe(
    DateTime.subtractDuration(INVITATION_LIST_EXPIRED_MILLIS),
    DateTime.formatIso,
  );
  const value_1 = yield* services.repo.listInvitations(workspaceId);
  const latestByEmail = latestInvitationsByEmail(value_1);
  const rows = EffectArray.filter(
    value_1,
    (i) =>
      latestByEmail.get(i.emailLower)?.id === i.id &&
      (i.status === "pending" || i.status === "expired") &&
      i.expiresAt > cutoff,
  );
  const users = yield* names(
    services,
    EffectArray.map(rows, (i) => i.invitedBy),
  );
  return EffectArray.map(rows, (i) => invitationView(i, users.get(i.invitedBy)?.name ?? "", now));
});

const writeInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "tokens">,
  member: MemberCaller,
  input: {
    readonly address: string;
    readonly emailLower: string;
    readonly role: InvitationRow["role"];
  },
  pending: Option.Option<InvitationRow>,
  now: string,
) {
  const { address, emailLower, role } = input;
  const workspaceId = member.workspaceId;
  const expiresAt = DateTime.makeUnsafe(now).pipe(
    DateTime.addDuration(INVITATION_TTL_MILLIS),
    DateTime.formatIso,
  );
  if (Option.isSome(pending)) {
    // An expired pending invitation is closed as expired; the re-invite gets a fresh InvitationId.
    const old = pending.value;
    yield* storeOnly(services.repo.updateInvitation({ ...old, status: "expired" }, old.revision));
  }
  const id = yield* newId(InvitationIdSchema.make);
  return yield* storeOnly(
    services.repo.insertInvitation({
      id,
      workspaceId,
      revision: 1,
      email: address,
      emailLower,
      role,
      status: "pending",
      tokenHash: yield* tokenHashOf(services, id, 0),
      sendEpoch: 0,
      workflowStartedAt: null,
      invitedBy: member.userId,
      createdAt: now,
      lastSentAt: now,
      expiresAt,
      acceptedBy: null,
    }),
  );
});

const lookupInvitationParticipants = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "directory">,
  member: MemberCaller,
  emailLower: string,
) {
  const workspaceId = member.workspaceId;
  const memberRows = yield* services.repo.listMembers(workspaceId);
  const users = yield* names(services, [
    ...EffectArray.map(memberRows, (m) => m.userId),
    member.userId,
  ]);
  if (
    EffectArray.some(memberRows, (m) => {
      const user = users.get(m.userId);
      return user !== undefined && EffectString.toLowerCase(user.email) === emailLower;
    })
  ) {
    return yield* Conflict.make({ reason: "duplicate" });
  }
  return users;
});

const lockWorkspaceForInvite = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  member: MemberCaller,
  role: InvitationRow["role"],
) {
  const { workspaceId } = member;
  const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
  yield* requireOpen(workspace, "member.invite");
  const actor = yield* recheck(services, member, workspaceId, "member.invite");
  yield* checkMembershipChange(actor, { _tag: "Invite", role });
  return workspace;
});

export const invite = Effect.fnUntraced(function* <E extends OnClaimError = never>(
  services: Pick<
    WorkspaceServices,
    "repo" | "directory" | "delivery" | "tokens" | "store" | "context"
  >,
  caller: Caller,
  email: string,
  role: Exclude<Role, "owner">,
  opts?: RequestOptions<E>,
) {
  yield* checkMembershipChange(caller, { _tag: "Invite", role });
  const member = yield* memberWorkspace(caller, "member.invite");
  const workspaceId = member.workspaceId;
  const value_1 = yield* preflight(services, member, workspaceId, "member.invite");
  // The stored role must still allow this invitation before a replay is served (R1c).
  yield* checkMembershipChange(value_1, {
    _tag: "Invite",
    role,
  });
  const address = EffectString.trim(email);
  if (!isValidEmail(address)) return yield* invalid(["email"], "request.malformed");
  return yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId },
      key: opts?.requestKey,
      onClaim: opts?.onClaim,
      method: "Workspaces.invite",
      payload: { schema: InvitePayload, value: { email: address, role } },
      result: InvitationViewSchema,
    },
    Effect.gen(function* () {
      const workspace = yield* lockWorkspaceForInvite(services, member, role);
      const now = yield* nowIso;
      const emailLower = EffectString.toLowerCase(address);
      const users = yield* lookupInvitationParticipants(services, member, emailLower);
      const inviterName = users.get(member.userId)?.name ?? "";
      const pending = yield* services.repo.findPendingInvitation(workspaceId, emailLower);
      if (Option.isSome(pending) && invitationStatus(pending.value, now) === "pending") {
        // Inviting an email with a pending invitation returns it (4.1 Idempotency).
        const existing = pending.value;
        return invitationView(existing, users.get(existing.invitedBy)?.name ?? "", now);
      }
      const row = yield* writeInvitation(
        services,
        member,
        { address, emailLower, role },
        pending,
        now,
      );
      yield* sendAfterCommit(services, row);
      yield* audit(caller, workspaceId, "member.invite", workspace.revision, [
        { path: `invitations.${row.id}`, before: null, after: { email: address, role } },
      ]);
      return invitationView(row, inviterName, now);
    }),
  );
});

export const resendInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "delivery" | "tokens" | "store" | "context">,
  ...[caller, id]: Parameters<WorkspacesImpl["resendInvitation"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "member.invite",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(workspace, "member.invite");
      const actor = yield* recheck(services, workspaceCaller, workspaceId, "member.invite");
      const invitation = yield* services.repo.lockInvitation(workspaceId, id);
      yield* manageAdminsFor(actor, invitation.role);
      const now = yield* nowIso;
      // Pending invitations only; an expired one is renewed by inviting the email again.
      if (invitationStatus(invitation, now) !== "pending") return yield* notPending();
      // C6: no second email within 60 s of the last one.
      if (
        DateTime.toEpochMillis(DateTime.makeUnsafe(now)) -
          DateTime.toEpochMillis(DateTime.makeUnsafe(invitation.lastSentAt)) <
        RESEND_COOLDOWN_MILLIS
      )
        return;
      const sendEpoch = invitation.sendEpoch + 1;
      const next = yield* storeOnly(
        services.repo.updateInvitation(
          {
            ...invitation,
            tokenHash: yield* tokenHashOf(services, invitation.id, sendEpoch),
            sendEpoch,
            workflowStartedAt: null,
            lastSentAt: now,
            expiresAt: DateTime.makeUnsafe(now).pipe(
              DateTime.addDuration(INVITATION_TTL_MILLIS),
              DateTime.formatIso,
            ),
          },
          invitation.revision,
        ),
      );
      yield* sendAfterCommit(services, next);
      yield* audit(caller, workspaceId, "member.invite.resend", workspace.revision, [
        {
          path: `invitations.${id}.expiresAt`,
          before: invitation.expiresAt,
          after: next.expiresAt,
        },
      ]);
    }),
  );
});

export const revokeInvitation = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store">,
  ...[caller, id]: Parameters<WorkspacesImpl["revokeInvitation"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "member.invite",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(workspace, "member.invite");
      const actor = yield* recheck(services, workspaceCaller, workspaceId, "member.invite");
      const invitation = yield* services.repo.lockInvitation(workspaceId, id);
      yield* manageAdminsFor(actor, invitation.role);
      const nowIso_1 = yield* nowIso;
      const status = invitationStatus(invitation, nowIso_1);
      // Idempotent by state: revoked or accepted stays as it is; expired can be revoked.
      if (status !== "pending" && status !== "expired") return;
      yield* storeOnly(
        services.repo.updateInvitation({ ...invitation, status: "revoked" }, invitation.revision),
      );
      yield* audit(caller, workspaceId, "member.invite.revoke", workspace.revision, [
        { path: `invitations.${id}.status`, before: status, after: "revoked" },
      ]);
    }),
  );
});

export const setRole = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store" | "credentialsRevoker">,
  ...[caller, userId, role]: Parameters<WorkspacesImpl["setRole"]>
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "member.setRole",
  );
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
      yield* requireOpen(workspace, "member.setRole");
      const actor = yield* recheck(services, workspaceCaller, workspaceId, "member.setRole");
      const found = yield* services.repo.findMembership(workspaceId, userId);
      if (Option.isNone(found)) {
        // C6: repeating a removal of a member removed from this Workspace succeeds; a
        // user who never belonged here stays NotFound (R2).
        const record = yield* services.repo.findMembershipRecord(workspaceId, userId);
        if (role === null && Option.isSome(record)) {
          return yield* checkMembershipChange(actor, {
            _tag: "Remove",
            targetRole: record.value.role,
          });
        }
        return yield* NotFound.make({ entity: "Member", id: userId });
      }
      const target = found.value;
      yield* checkMembershipChange(
        actor,
        role === null
          ? { _tag: "Remove", targetRole: target.role }
          : { _tag: "SetRole", targetRole: target.role, role },
      );
      if (role === target.role) return;
      if (role === null) {
        const nowIso_1 = yield* nowIso;
        // W8 / ADR-0017: ends membership and revokes member credentials in the same transaction.
        yield* storeOnly(services.repo.removeMembership(target, nowIso_1));
        if (Option.isSome(services.credentialsRevoker)) {
          yield* services.credentialsRevoker.value.revokeForMember(workspaceId, userId);
        }
      } else {
        yield* storeOnly(services.repo.updateMembership({ ...target, role }, target.revision));
      }
      yield* audit(
        caller,
        workspaceId,
        role === null ? "member.remove" : "member.setRole",
        workspace.revision,
        [{ path: `members.${userId}`, before: target.role, after: role }],
      );
    }),
  );
});

export const leave = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store" | "credentialsRevoker">,
  ...[caller]: Parameters<WorkspacesImpl["leave"]>
) {
  yield* checkMembershipChange(caller, { _tag: "Leave" });
  const member = yield* memberWorkspace(caller, "member.leave");
  yield* services.store.transaction(
    Effect.gen(function* () {
      const workspace = yield* storeOnly(services.repo.lockWorkspace(member.workspaceId));
      yield* requireOpen(workspace, "member.leave");
      const found = yield* services.repo.findMembership(member.workspaceId, member.userId);
      if (Option.isNone(found)) return;
      // R3 against the stored role: a caller promoted to owner since entering cannot leave.
      if (found.value.role === "owner") {
        return yield* Conflict.make({
          reason: "illegal_transition",
          detail: "member.owner_cannot_leave",
        });
      }
      const nowIso_1 = yield* nowIso;
      yield* storeOnly(services.repo.removeMembership(found.value, nowIso_1));
      if (Option.isSome(services.credentialsRevoker)) {
        yield* services.credentialsRevoker.value.revokeForMember(member.workspaceId, member.userId);
      }
      yield* audit(caller, member.workspaceId, "member.leave", workspace.revision, [
        { path: `members.${member.userId}`, before: found.value.role, after: null },
      ]);
    }),
  );
});

const TransferOwnershipPayload = Schema.Struct({
  from: UserIdSchema,
  to: UserIdSchema,
});

const TransferOwnershipResult = Schema.Struct({
  ok: Schema.Literal(true),
});

const preflightTransfer = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo">,
  member: MemberCaller,
  hasKey: boolean,
) {
  const workspace = yield* storeOnly(services.repo.getWorkspace(member.workspaceId));
  yield* requireOpen(workspace, "workspace.transferOwnership");
  const stored = yield* services.repo.findMembership(member.workspaceId, member.userId);
  if (Option.isNone(stored)) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
  const canReplayAsFormerOwner = hasKey && stored.value.role === "admin";
  if (stored.value.role !== "owner" && !canReplayAsFormerOwner) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
});

const applyTransferOwnership = Effect.fnUntraced(function* (
  services: Pick<WorkspaceServices, "repo" | "store">,
  caller: Caller,
  member: MemberCaller,
  to: UserId,
) {
  const workspaceId = member.workspaceId;
  const workspace = yield* storeOnly(services.repo.lockWorkspace(workspaceId));
  yield* requireOpen(workspace, "workspace.transferOwnership");
  const self = yield* services.repo.findMembership(workspaceId, member.userId);
  if (
    Option.isNone(self) ||
    self.value.role !== "owner" ||
    !can(member, "workspace.transferOwnership")
  ) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
  if (to === member.userId) return yield* Conflict.make({ reason: "illegal_transition" });
  const target = yield* services.repo.findMembership(workspaceId, to);
  if (Option.isNone(target)) return yield* NotFound.make({ entity: "Member", id: to });
  // W4: one transaction; the caller becomes admin first, so a unique owner index
  // never sees two owners.
  yield* storeOnly(
    services.repo.updateMembership({ ...self.value, role: "admin" }, self.value.revision),
  );
  yield* storeOnly(
    services.repo.updateMembership({ ...target.value, role: "owner" }, target.value.revision),
  );
  yield* audit(caller, workspaceId, "workspace.transferOwnership", workspace.revision, [
    { path: `members.${to}`, before: target.value.role, after: "owner" },
    { path: `members.${member.userId}`, before: "owner", after: "admin" },
  ]);
  return { ok: true as const };
});

export const transferOwnership = Effect.fnUntraced(function* <E extends OnClaimError = never>(
  services: Pick<WorkspaceServices, "repo" | "store">,
  caller: Caller,
  to: UserId,
  opts?: RequestOptions<E>,
) {
  // Admit a former owner who re-entered as admin when replaying a keyed transfer (C3),
  // while still enforcing caller kind and scopes before touching the store.
  const member = yield* memberWorkspace(caller, "workspace.transferOwnership");
  if (!can({ ...member, role: "owner" }, "workspace.transferOwnership")) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
  const hasKey = opts?.requestKey !== undefined;
  if (!(hasKey || can(member, "workspace.transferOwnership"))) {
    return yield* Forbidden.make({ action: "workspace.transferOwnership" });
  }
  yield* preflightTransfer(services, member, hasKey);
  yield* withIdempotency(
    {
      scope: { _tag: "Workspace", workspaceId: member.workspaceId },
      key: opts?.requestKey,
      onClaim: opts?.onClaim,
      method: "Workspaces.transferOwnership",
      payload: { schema: TransferOwnershipPayload, value: { from: member.userId, to } },
      result: TransferOwnershipResult,
    },
    applyTransferOwnership(services, caller, member, to),
  );
});
