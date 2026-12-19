import type { MemberView, UserId } from "@kvitbit/domain/contract";
import { inWorkspace } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { hrefOf } from "../../navigation/routes";
import { useApi, useRemote } from "../../runtime/api-runtime";
import {
  Banner,
  Button,
  Card,
  FormSectionSkeleton,
  RemoteView,
  Section,
  SegmentedChoice,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { DeleteAccountSection } from "../account/account-danger";
import { DataExportCard } from "../reports/data-export";
import { ReauthErrorBanner } from "../shared/reauth-error-banner";
import { forkFeatureEffect } from "../ui-effect";
import { canCloseWorkspace, canTransferOwnership } from "./permissions";
import { type FormErrorState, formErrorFrom, noFormError } from "./settings-feedback";

/** Settings -> Danger zone (flows 2.8, 2.9): transfer ownership, close workspace (owner only), and delete account. */
export function DangerZoneSection() {
  const { workspace, reload: reloadWorkspaces } = useWorkspace();
  const api = useApi();
  const i18n = useI18n();
  const { t, local } = i18n;
  const overlay = useOverlay();

  const canTransfer = canTransferOwnership(workspace.role, workspace.closed);
  const canClose = canCloseWorkspace(workspace.role, workspace.closed);

  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState<"transfer" | "close" | null>(null);
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);
  const { membersRemote, targetAdminId, setTargetAdminId, transfer } = useOwnershipTransfer(
    canTransfer,
    setBusy,
    setErrorState,
  );

  const dangerZoneReturnTo = hrefOf({
    _tag: "Settings",
    ws: workspace.slug,
    section: "dangerZone",
  });

  if (!(canTransfer || canClose)) {
    return (
      <View className="gap-4">
        <DataExportCard key={workspace.id} workspaceId={workspace.id} />
        <Banner
          text={local({
            cs: "Tuto sekci může spravovat pouze vlastník workspace.",
            en: "Only the workspace owner can manage these actions.",
            pl: "Tymi działaniami może zarządzać tylko właściciel przestrzeni roboczej.",
            sk: "Tieto akcie môže spravovať iba vlastník pracovného priestoru.",
            uk: "Керувати цими діями може лише власник робочого простору.",
            vi: "Chỉ chủ sở hữu không gian làm việc mới có thể quản lý các thao tác này.",
          })}
          tone="info"
        />
        <DeleteAccountSection returnTo={dangerZoneReturnTo} />
      </View>
    );
  }

  const handleClose = Effect.fn("danger-zone-section.handleClose")(function* () {
    if (Str.trim(confirmName) !== workspace.name) return;
    const confirmed = yield* Effect.promise(() =>
      overlay.confirm({
        title: t("settings.dangerZone.close"),
        body: t("settings.dangerZone.closeBody"),
        confirmLabel: t("settings.dangerZone.close"),
        cancelLabel: t("common.action.cancel"),
        destructive: true,
      }),
    );
    if (!confirmed) return;
    setBusy("close");
    setErrorState(noFormError);
    const result = yield* Effect.promise(() =>
      api.run((client) =>
        client.workspace.close({
          params: inWorkspace(workspace.id),
          payload: { confirmName: Str.trim(confirmName) },
        }),
      ),
    );
    setBusy(null);
    if (result._tag === "Ok") {
      reloadWorkspaces();
      router.replace("/");
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  return (
    <View className="gap-4">
      <ReauthErrorBanner
        text={errorState.banner}
        reauthRequired={errorState.reauthRequired}
        returnTo={dangerZoneReturnTo}
      />

      <DataExportCard key={workspace.id} workspaceId={workspace.id} />

      <Section title={t("settings.dangerZone.transfer")}>
        <RemoteView
          state={membersRemote.state}
          onRetry={membersRemote.reload}
          loading={<FormSectionSkeleton fields={2} label={t("common.state.loading")} />}
        >
          {(members) => (
            <TransferOwnershipCard
              members={members}
              targetAdminId={targetAdminId}
              busy={busy === "transfer"}
              onChooseAdmin={setTargetAdminId}
              onTransfer={transfer}
            />
          )}
        </RemoteView>
      </Section>

      <CloseWorkspaceCard
        workspaceName={workspace.name}
        confirmName={confirmName}
        busy={busy === "close"}
        onChangeConfirmName={setConfirmName}
        onClose={() => forkFeatureEffect(handleClose())}
      />

      <DeleteAccountSection returnTo={dangerZoneReturnTo} />
    </View>
  );
}

function CloseWorkspaceCard({
  workspaceName,
  confirmName,
  busy,
  onChangeConfirmName,
  onClose,
}: {
  workspaceName: string;
  confirmName: string;
  busy: boolean;
  onChangeConfirmName: (value: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Section title={t("settings.dangerZone.close")}>
      <Card>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {t("settings.dangerZone.closeBody")}
        </Text>
        <Banner text={t("settings.dangerZone.retention")} tone="warning" />
        <TextField
          testID="danger-close-confirm"
          label={t("settings.dangerZone.closeConfirm", { name: workspaceName })}
          value={confirmName}
          onChangeText={onChangeConfirmName}
        />
        <Button
          testID="danger-close-submit"
          kind="danger"
          label={t("settings.dangerZone.close")}
          busy={busy}
          disabled={Str.trim(confirmName) !== workspaceName}
          onPress={onClose}
        />
      </Card>
    </Section>
  );
}

function useOwnershipTransfer(
  canTransfer: boolean,
  setBusy: (operation: "transfer" | null) => void,
  setErrorState: (error: FormErrorState) => void,
) {
  const { workspace, reload: reloadWorkspaces } = useWorkspace();
  const api = useApi();
  const i18n = useI18n();
  const { t } = i18n;
  const overlay = useOverlay();

  const membersRemote = useRemote(
    useMemo(
      () =>
        canTransfer
          ? (client: OnlineClient) => client.team.listMembers({ params: inWorkspace(workspace.id) })
          : null,
      [workspace.id, canTransfer],
    ),
  );

  const [targetAdminId, setTargetAdminId] = useState<UserId | null>(null);

  const handleTransfer = Effect.fn("danger-zone-section.handleTransfer")(function* (
    admins: ReadonlyArray<MemberView>,
  ) {
    if (targetAdminId === null) return;
    const picked = Option.getOrUndefined(Arr.findFirst(admins, (m) => m.userId === targetAdminId));
    if (picked === undefined) return;
    const confirmed = yield* Effect.promise(() =>
      overlay.confirm({
        title: t("settings.dangerZone.transferConfirm", { name: picked.name }),
        body: t("settings.dangerZone.transferBody"),
        confirmLabel: t("settings.dangerZone.transfer"),
        cancelLabel: t("common.action.cancel"),
        destructive: true,
      }),
    );
    if (!confirmed) return;
    setBusy("transfer");
    setErrorState(noFormError);
    const result = yield* Effect.promise(() =>
      api.run((client) =>
        client.team.transferOwnership({
          params: inWorkspace(workspace.id),
          headers: {},
          payload: { to: targetAdminId },
        }),
      ),
    );
    setBusy(null);
    if (result._tag === "Ok") {
      reloadWorkspaces();
      overlay.toast(t("common.toast.saved"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  return {
    membersRemote,
    targetAdminId,
    setTargetAdminId,
    transfer: (admins: ReadonlyArray<MemberView>) => forkFeatureEffect(handleTransfer(admins)),
  };
}

function TransferOwnershipCard(props: {
  readonly members: ReadonlyArray<MemberView>;
  readonly targetAdminId: UserId | null;
  readonly busy: boolean;
  readonly onChooseAdmin: (userId: UserId) => void;
  readonly onTransfer: (admins: ReadonlyArray<MemberView>) => void;
}) {
  const { t, local } = useI18n();
  const admins = Arr.filter(props.members, (member) => member.role === "admin");
  return (
    <Card>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("settings.dangerZone.transferBody")}
      </Text>
      {admins.length === 0 ? (
        <Text variant="meta" color="onSurfaceVariant">
          {local({
            cs: "Nejprve povyšte některého člena na roli Správce v sekci Tým.",
            en: "Promote a member to Admin in Team settings first.",
            pl: "Najpierw nadaj jednemu z członków rolę Administrator w sekcji Zespół.",
            sk: "Najprv povýšte niektorého člena na rolu Správca v sekcii Tím.",
            uk: "Спочатку надайте комусь із учасників роль «Адміністратор» у розділі «Команда».",
            vi: "Trước tiên, hãy nâng một thành viên lên vai trò Quản trị viên trong mục Nhóm.",
          })}
        </Text>
      ) : (
        <>
          <SegmentedChoice<UserId>
            label={t("settings.dangerZone.transferPick")}
            value={props.targetAdminId}
            choices={Arr.map(admins, (admin) => ({ value: admin.userId, label: admin.name }))}
            onChange={props.onChooseAdmin}
          />
          <Button
            testID="danger-transfer-submit"
            kind="danger"
            label={t("settings.dangerZone.transfer")}
            busy={props.busy}
            disabled={props.targetAdminId === null}
            onPress={() => props.onTransfer(admins)}
          />
        </>
      )}
    </Card>
  );
}
