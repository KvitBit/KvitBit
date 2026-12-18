import type { InvitationView, MemberView, WorkspaceSummary } from "@kvitbit/domain/contract";
import { idempotencyHeaders, inWorkspace } from "@kvitbit/ui-port/api";
import { formatInstantDate } from "@kvitbit/ui-port/format";
import { CachedCollection, type OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { router } from "expo-router";
import MailPlus from "lucide-react-native/icons/mail-plus";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Trash2 from "lucide-react-native/icons/trash";
import UserMinus from "lucide-react-native/icons/user-minus";
import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi, useRemote } from "../../runtime/api-runtime";
import { runRequestIntent } from "../../runtime/request-intent";
import { useSession } from "../../session/session-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  ListSkeleton,
  RemoteView,
  Section,
  SegmentedChoice,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { requestOwner } from "../shared/request-owner";
import { forkFeatureEffect } from "../shared/ui-effect";
import {
  canLeaveWorkspace,
  canManageInvitations,
  canManageMember,
  type InvitationRole,
  invitableRolesFor,
} from "./permissions";
import {
  type FormErrorState,
  fieldErrorText,
  formErrorFrom,
  noFormError,
} from "./settings-feedback";

type TeamLists = ReturnType<typeof useTeamLists>;
type InviteDraft = ReturnType<typeof useInviteDraft>;
type TeamMutation = ReturnType<typeof useTeamMutation>;
interface TeamActions {
  readonly workspace: WorkspaceSummary;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly t: I18n["t"];
  readonly mutate: TeamMutation["mutate"];
}
type RoleChoices = ReadonlyArray<{ readonly value: InvitationRole; readonly label: string }>;

/** Settings -> Team (flows 2.4, 2.6, 2.7): members, role changes, invitations, leave workspace. */
export function TeamSection() {
  const { workspace, reload: reloadWorkspaces } = useWorkspace();
  const session = useSession();
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();

  const currentUserId = session.state.status === "signed-in" ? session.state.user.id : null;
  const canInvite = canManageInvitations(workspace.role, workspace.closed);
  const lists = useTeamLists(workspace.id, canInvite);
  const draft = useInviteDraft();
  const mutation = useTeamMutation(api, i18n);
  const actions = { workspace, overlay, t: i18n.t, mutate: mutation.mutate };
  const choices = Arr.map(invitableRolesFor(workspace.role), (role) => ({
    value: role,
    label: i18n.t(`enum.role.${role}`),
  }));

  return (
    <View className="gap-4">
      {!canInvite && <Banner text={i18n.t("settings.readOnly")} tone="info" />}
      {mutation.errorState.banner !== null && (
        <Banner text={mutation.errorState.banner} tone="error" />
      )}
      {canInvite && (
        <InviteForm
          draft={draft}
          choices={choices}
          i18n={i18n}
          error={mutation.errorState}
          onSubmit={() =>
            forkFeatureEffect(
              handleInvite({
                api,
                workspaceId: workspace.id,
                overlay,
                i18n,
                draft,
                canInvite,
                currentUserId,
                reload: lists.invitations.reload,
                setErrorState: mutation.setErrorState,
              }),
            )
          }
        />
      )}
      <TeamMembers
        remote={lists.members}
        actions={actions}
        currentUserId={currentUserId}
        choices={choices}
        busyId={mutation.busyId}
      />
      {canInvite && (
        <TeamInvitations remote={lists.invitations} actions={actions} busyId={mutation.busyId} />
      )}
      <LeaveWorkspace
        actions={actions}
        busy={mutation.busyId === "leave"}
        reloadWorkspaces={reloadWorkspaces}
      />
    </View>
  );
}

function useTeamLists(workspaceId: WorkspaceSummary["id"], canInvite: boolean) {
  const members = useRemote({
    call: useCallback(
      (client: OnlineClient) => client.team.listMembers({ params: inWorkspace(workspaceId) }),
      [workspaceId],
    ),
    workspaceId,
    collections: CachedCollection.literals,
  });
  const invitations = useRemote({
    call: useMemo(
      () =>
        canInvite
          ? (client: OnlineClient) =>
              client.team.listInvitations({ params: inWorkspace(workspaceId) })
          : null,
      [workspaceId, canInvite],
    ),
    workspaceId,
    collections: CachedCollection.literals,
  });
  return { members, invitations };
}

function useInviteDraft() {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InvitationRole>("member");
  const [inviting, setInviting] = useState(false);
  return { email, setEmail, role, setRole, inviting, setInviting };
}

function useTeamMutation(api: ApiRunner, i18n: I18n) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);

  const mutate = Effect.fnUntraced(function* <A, E>(
    id: string,
    call: (client: OnlineClient) => Effect.Effect<A, E>,
    onSuccess: () => void,
  ) {
    setBusyId(id);
    setErrorState(noFormError);
    const result = yield* Effect.promise(() => api.run(call));
    setBusyId(null);
    if (result._tag === "Ok") {
      onSuccess();
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });
  return { busyId, errorState, setErrorState, mutate };
}

const handleInvite = Effect.fn("team-section.handleInvite")(function* (input: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceSummary["id"];
  readonly overlay: TeamActions["overlay"];
  readonly i18n: I18n;
  readonly draft: InviteDraft;
  readonly canInvite: boolean;
  readonly currentUserId: string | null;
  readonly reload: () => void;
  readonly setErrorState: TeamMutation["setErrorState"];
}) {
  const {
    api,
    workspaceId,
    overlay,
    i18n,
    draft,
    canInvite,
    currentUserId,
    reload,
    setErrorState,
  } = input;
  if (!canInvite || currentUserId === null || draft.inviting === true) return;
  const email = Str.trim(draft.email);
  if (email === "") return;
  const owner = requestOwner([api.origin, currentUserId, workspaceId]);
  if (owner === null) return;
  draft.setInviting(true);
  setErrorState(noFormError);
  const payload = { email, role: draft.role };
  const result = yield* Effect.promise(() =>
    runRequestIntent(owner, "workspace/invite", payload, (key) =>
      api.run((client) =>
        client.team.invite({
          params: inWorkspace(workspaceId),
          headers: idempotencyHeaders(key),
          payload,
        }),
      ),
    ),
  );
  draft.setInviting(false);
  if (result._tag === "Ok") {
    draft.setEmail("");
    reload();
    overlay.toast(i18n.t("settings.team.inviteSent", { email }));
  } else {
    setErrorState(formErrorFrom(result.error, i18n));
  }
});

const handleSetRole = Effect.fn("team-section.handleSetRole")(function* (
  actions: TeamActions,
  reload: () => void,
  member: MemberView,
  role: InvitationRole,
) {
  if (member.role === role) return;
  yield* actions.mutate(
    member.userId,
    (client) =>
      client.team.setRole({
        params: inWorkspace(actions.workspace.id, { userId: member.userId }),
        payload: { role },
      }),
    () => {
      reload();
      actions.overlay.toast(actions.t("common.toast.saved"));
    },
  );
});

const handleRemoveMember = Effect.fn("team-section.handleRemoveMember")(function* (
  actions: TeamActions,
  reload: () => void,
  member: MemberView,
) {
  const { t, overlay } = actions;
  const confirmed = yield* Effect.promise(() =>
    overlay.confirm({
      title: t("settings.team.removeTitle", { name: member.name }),
      body: t("settings.team.removeBody"),
      confirmLabel: t("settings.team.remove"),
      cancelLabel: t("common.action.cancel"),
      destructive: true,
    }),
  );
  if (!confirmed) return;
  yield* actions.mutate(
    member.userId,
    (client) =>
      client.team.removeMember({
        params: inWorkspace(actions.workspace.id, { userId: member.userId }),
      }),
    () => {
      reload();
      overlay.toast(t("common.toast.deleted"));
    },
  );
});

const handleResendInvitation = Effect.fn("team-section.handleResendInvitation")(function* (
  actions: TeamActions,
  reload: () => void,
  inv: InvitationView,
) {
  yield* actions.mutate(
    inv.id,
    (client) =>
      client.team.resendInvitation({
        params: inWorkspace(actions.workspace.id, { invitationId: inv.id }),
      }),
    () => {
      reload();
      actions.overlay.toast(actions.t("settings.team.inviteSent", { email: inv.email }));
    },
  );
});

const handleRevokeInvitation = Effect.fn("team-section.handleRevokeInvitation")(function* (
  actions: TeamActions,
  reload: () => void,
  inv: InvitationView,
) {
  yield* actions.mutate(
    inv.id,
    (client) =>
      client.team.revokeInvitation({
        params: inWorkspace(actions.workspace.id, { invitationId: inv.id }),
      }),
    () => {
      reload();
      actions.overlay.toast(actions.t("common.toast.deleted"));
    },
  );
});

const handleLeave = Effect.fn("team-section.handleLeave")(function* (
  actions: TeamActions,
  reloadWorkspaces: () => void,
) {
  const { workspace, t, overlay } = actions;
  if (!canLeaveWorkspace(workspace.role)) return;
  const confirmed = yield* Effect.promise(() =>
    overlay.confirm({
      title: t("settings.team.leaveTitle", { workspace: workspace.name }),
      body: t("settings.team.leaveBody"),
      confirmLabel: t("settings.team.leave"),
      cancelLabel: t("common.action.cancel"),
      destructive: true,
    }),
  );
  if (!confirmed) return;
  yield* actions.mutate(
    "leave",
    (client) => client.team.leave({ params: inWorkspace(workspace.id) }),
    () => {
      reloadWorkspaces();
      router.replace("/");
    },
  );
});

function InviteForm(props: {
  readonly draft: InviteDraft;
  readonly choices: RoleChoices;
  readonly i18n: I18n;
  readonly error: FormErrorState;
  readonly onSubmit: () => void;
}) {
  const { draft, i18n } = props;
  const { t } = i18n;
  return (
    <Section title={t("settings.team.invite")}>
      <Card>
        <TextField
          label={t("settings.team.inviteEmail")}
          value={draft.email}
          keyboardType="email-address"
          autoCapitalize="none"
          error={fieldErrorText(props.error, ["email"], i18n)}
          onChangeText={draft.setEmail}
        />
        <SegmentedChoice<InvitationRole>
          label={t("settings.team.inviteRole")}
          value={draft.role}
          choices={props.choices}
          onChange={draft.setRole}
        />
        <Text variant="meta" color="onSurfaceVariant">
          {t(`enum.roleHint.${draft.role}`)}
        </Text>
        <Button
          testID="team-invite-submit"
          kind="filled"
          icon={MailPlus}
          label={t("settings.team.invite")}
          busy={draft.inviting}
          disabled={Str.trim(draft.email) === ""}
          onPress={props.onSubmit}
        />
      </Card>
    </Section>
  );
}

function TeamMembers(props: {
  readonly remote: TeamLists["members"];
  readonly actions: TeamActions;
  readonly currentUserId: string | null;
  readonly choices: RoleChoices;
  readonly busyId: string | null;
}) {
  return (
    <Section title={props.actions.t("settings.team.members")}>
      <RemoteView
        state={props.remote.state}
        onRetry={props.remote.reload}
        loading={<ListSkeleton rows={3} showLeading={false} />}
        cachedNotice={true}
      >
        {(members) => (
          <View className="gap-4">
            {Arr.map(members, (member) => (
              <TeamMember
                key={member.userId}
                member={member}
                actions={props.actions}
                currentUserId={props.currentUserId}
                choices={props.choices}
                busy={props.busyId === member.userId}
                reload={props.remote.reload}
              />
            ))}
          </View>
        )}
      </RemoteView>
    </Section>
  );
}

function TeamMember(props: {
  readonly member: MemberView;
  readonly actions: TeamActions;
  readonly currentUserId: string | null;
  readonly choices: RoleChoices;
  readonly busy: boolean;
  readonly reload: () => void;
}) {
  const { member, actions, currentUserId, reload } = props;
  const { workspace, t } = actions;
  const isSelf = currentUserId !== null && member.userId === currentUserId;
  const manageable = !isSelf && canManageMember(workspace.role, member.role, workspace.closed);
  return (
    <Card>
      <View className="flex-row flex-wrap items-center gap-2">
        <View className="flex-1">
          <Text variant="titleSmall">{member.name}</Text>
          <Text variant="meta" color="onSurfaceVariant">
            {member.email}
          </Text>
        </View>
        {isSelf && <Badge label={t("settings.team.you")} tone="info" />}
        <Badge label={t(`enum.role.${member.role}`)} tone="neutral" />
      </View>
      {manageable && (
        <View className="gap-2 pt-1">
          <SegmentedChoice<InvitationRole>
            label={t("settings.team.changeRole")}
            value={member.role === "owner" ? null : member.role}
            choices={props.choices}
            onChange={(nextRole) =>
              forkFeatureEffect(handleSetRole(actions, reload, member, nextRole))
            }
          />
          <Button
            kind="text"
            icon={UserMinus}
            label={t("settings.team.remove")}
            busy={props.busy}
            onPress={() => forkFeatureEffect(handleRemoveMember(actions, reload, member))}
          />
        </View>
      )}
    </Card>
  );
}

function TeamInvitations(props: {
  readonly remote: TeamLists["invitations"];
  readonly actions: TeamActions;
  readonly busyId: string | null;
}) {
  return (
    <Section title={props.actions.t("settings.team.invitations")}>
      <RemoteView
        state={props.remote.state}
        onRetry={props.remote.reload}
        loading={<ListSkeleton rows={3} showLeading={false} />}
        preserveStaleOnFailure={false}
      >
        {(invitations) =>
          invitations.length === 0 ? (
            <Card>
              <Text variant="meta" color="onSurfaceVariant">
                {props.actions.t("common.state.empty")}
              </Text>
            </Card>
          ) : (
            <View className="gap-4">
              {Arr.map(invitations, (inv) => (
                <TeamInvitation
                  key={inv.id}
                  inv={inv}
                  actions={props.actions}
                  busy={props.busyId === inv.id}
                  reload={props.remote.reload}
                />
              ))}
            </View>
          )
        }
      </RemoteView>
    </Section>
  );
}

function TeamInvitation(props: {
  readonly inv: InvitationView;
  readonly actions: TeamActions;
  readonly busy: boolean;
  readonly reload: () => void;
}) {
  const { inv, actions, busy, reload } = props;
  const { locale } = useI18n();
  const { t } = actions;
  const pending = inv.status === "pending";
  return (
    <Card>
      <View className="flex-row flex-wrap items-center gap-2">
        <View className="flex-1">
          <Text variant="titleSmall">{inv.email}</Text>
          <Text variant="meta" color="onSurfaceVariant">
            {t("settings.team.invitedBy", { name: inv.invitedBy.name })} ·{" "}
            {t("settings.team.expiresOn", {
              date: formatInstantDate({ locale, instant: inv.expiresAt }),
            })}
          </Text>
        </View>
        <Badge label={t(`enum.role.${inv.role}`)} tone="neutral" />
        <Badge
          label={t(`enum.invitationStatus.${inv.status}`)}
          tone={pending ? "info" : "warning"}
        />
      </View>
      {pending && (
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            kind="outlined"
            icon={RefreshCw}
            label={t("settings.team.resend")}
            busy={busy}
            onPress={() => forkFeatureEffect(handleResendInvitation(actions, reload, inv))}
          />
          <Button
            kind="text"
            icon={Trash2}
            label={t("settings.team.revoke")}
            busy={busy}
            onPress={() => forkFeatureEffect(handleRevokeInvitation(actions, reload, inv))}
          />
        </View>
      )}
    </Card>
  );
}

function LeaveWorkspace(props: {
  readonly actions: TeamActions;
  readonly busy: boolean;
  readonly reloadWorkspaces: () => void;
}) {
  const { actions } = props;
  const { workspace, t } = actions;
  return (
    <Section title={t("settings.team.leave")}>
      <Card>
        {canLeaveWorkspace(workspace.role) ? (
          <Button
            testID="team-leave-button"
            kind="danger"
            label={t("settings.team.leave")}
            busy={props.busy}
            onPress={() => forkFeatureEffect(handleLeave(actions, props.reloadWorkspaces))}
          />
        ) : (
          <Text variant="meta" color="onSurfaceVariant">
            {t("settings.team.lastOwner")}
          </Text>
        )}
      </Card>
    </Section>
  );
}
