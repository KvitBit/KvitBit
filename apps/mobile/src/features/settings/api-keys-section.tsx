import type { AccessMode, ApiKeyCreate, ApiKeyCreated, ApiKeyView } from "@kvitbit/api-contract";
import { IsoDate } from "@kvitbit/domain/contract";
import { inWorkspace } from "@kvitbit/ui-port/api";
import { formatInstantDate } from "@kvitbit/ui-port/format";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import {
  type AreaLevel,
  presetAvailable,
  roleScopeCeiling,
  ScopePicker,
  type ScopePickerState,
  toAccessRequest,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import Copy from "lucide-react-native/icons/copy";
import KeyRound from "lucide-react-native/icons/key-round";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { copyToClipboard } from "../../platform/clipboard";
import { useApi, useRemote } from "../../runtime/api-runtime";
import {
  Badge,
  Banner,
  Button,
  Card,
  DateField,
  EmptyState,
  ListSkeleton,
  RemoteView,
  Section,
  SegmentedChoice,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { forkFeatureEffect } from "../shared/ui-effect";
import { canManageApiKeys } from "./permissions";
import {
  type FormErrorState,
  fieldErrorText,
  formErrorFrom,
  noFormError,
} from "./settings-feedback";

const AREA_LEVELS: ReadonlyArray<AreaLevel> = ["none", "read", "write"];

/** Settings -> API keys (flow 10.7): list, create with ScopePicker + one-time secret, revoke. */
export function ApiKeysSection() {
  const context = useApiKeysContext();
  const { editable, errorState, i18n } = context;
  const { t } = i18n;
  const creation = useApiKeyCreation(context);
  const revocation = useApiKeyRevocation(context);

  if (!editable) {
    return (
      <View className="gap-4">
        <Banner text={t("settings.readOnly")} tone="info" />
      </View>
    );
  }

  return (
    <View className="gap-4">
      {errorState.banner !== null && <Banner text={errorState.banner} tone="error" />}

      {creation.secret !== null && (
        <ApiKeySecretCard
          i18n={i18n}
          overlay={context.overlay}
          secret={creation.secret.secret}
          onDismiss={creation.dismissSecret}
        />
      )}

      {creation.open === true && (
        <ApiKeyCreateForm
          draft={creation.draft}
          errorState={errorState}
          i18n={i18n}
          saving={creation.saving}
          onSubmit={creation.submit}
          onCancel={creation.cancelForm}
        />
      )}

      <ApiKeyList
        remote={context.remote}
        creatingOpen={creation.open}
        revokingId={revocation.id}
        t={t}
        onOpen={creation.openForm}
        onRevoke={revocation.revoke}
      />
    </View>
  );
}

function useApiKeysContext() {
  const { workspace } = useWorkspace();
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();

  const editable = canManageApiKeys(workspace.role, workspace.closed);
  const remote = useRemote(
    useMemo(
      () =>
        editable
          ? (client: OnlineClient) =>
              client.apiKeys.listApiKeys({ params: inWorkspace(workspace.id) })
          : null,
      [workspace.id, editable],
    ),
  );

  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);
  return { workspace, api, i18n, overlay, editable, remote, errorState, setErrorState };
}

type ApiKeysContext = ReturnType<typeof useApiKeysContext>;

function defaultPicker(role: ApiKeysContext["workspace"]["role"]) {
  return ScopePicker.choosePreset(ScopePicker.init(roleScopeCeiling(role)), "read");
}

function apiKeyPayload({
  name,
  expiresOn,
  picker,
}: Pick<ApiKeyDraft, "name" | "expiresOn" | "picker">): ApiKeyCreate | undefined {
  const trimmedName = Str.trim(name);
  const access = toAccessRequest(picker);
  if (trimmedName === "" || Option.isNone(access)) return;

  const expiry = Str.trim(expiresOn);
  const names =
    expiry === ""
      ? { name: trimmedName }
      : { name: trimmedName, expiresOn: IsoDate.make(expiry, { disableChecks: true }) };
  return access.value.access === "custom"
    ? { ...names, access: "custom", scopes: access.value.scopes }
    : { ...names, access: access.value.access };
}

function useApiKeyCreation({ api, workspace, i18n, remote, setErrorState }: ApiKeysContext) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [picker, setPicker] = useState<ScopePickerState>(() => defaultPicker(workspace.role));
  const [secret, setSecret] = useState<ApiKeyCreated | null>(null);
  const [saving, setSaving] = useState(false);

  const handleCreate = Effect.fn("api-keys-section.handleCreate")(function* () {
    const payload = apiKeyPayload({ name, expiresOn, picker });
    if (payload === undefined) return;

    setSaving(true);
    setErrorState(noFormError);
    const result = yield* Effect.promise(() =>
      api.run((client) =>
        client.apiKeys.createApiKey({
          params: inWorkspace(workspace.id),
          payload,
        }),
      ),
    );
    setSaving(false);
    if (result._tag === "Ok") {
      setSecret(result.value);
      setOpen(false);
      setName("");
      setExpiresOn("");
      setPicker(defaultPicker(workspace.role));
      remote.reload();
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  const cancelForm = () => {
    setOpen(false);
    setErrorState(noFormError);
  };

  return {
    open,
    secret,
    saving,
    draft: { name, setName, expiresOn, setExpiresOn, picker, setPicker },
    openForm: () => setOpen(true),
    cancelForm,
    dismissSecret: () => setSecret(null),
    submit: () => forkFeatureEffect(handleCreate()),
  };
}

type ApiKeyDraft = ReturnType<typeof useApiKeyCreation>["draft"];

const copyApiKeySecret = Effect.fn("api-keys-section.handleCopySecret")(function* (
  overlay: ApiKeysContext["overlay"],
  t: I18n["t"],
  secret: string,
) {
  const copied = yield* copyToClipboard(secret);
  if (copied) overlay.toast(t("common.toast.copied"));
});

function useApiKeyRevocation({
  api,
  workspace,
  i18n,
  overlay,
  remote,
  setErrorState,
}: ApiKeysContext) {
  const [id, setRevokingId] = useState<string | null>(null);
  const { t } = i18n;

  const handleRevoke = Effect.fn("api-keys-section.handleRevoke")(function* (key: ApiKeyView) {
    const confirmed = yield* Effect.promise(() =>
      overlay.confirm({
        title: t("settings.apiKeys.revokeTitle", { name: key.name }),
        body: t("settings.apiKeys.revokeBody"),
        confirmLabel: t("common.action.revoke"),
        cancelLabel: t("common.action.cancel"),
        destructive: true,
      }),
    );
    if (!confirmed) return;
    setRevokingId(key.id);
    setErrorState(noFormError);
    const result = yield* Effect.promise(() =>
      api.run((client) =>
        client.apiKeys.revokeApiKey({
          params: inWorkspace(workspace.id, { keyId: key.id }),
        }),
      ),
    );
    setRevokingId(null);
    if (result._tag === "Ok") {
      remote.reload();
      overlay.toast(t("common.toast.deleted"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  return { id, revoke: (key: ApiKeyView) => forkFeatureEffect(handleRevoke(key)) };
}

function ApiKeySecretCard({
  i18n: { t },
  overlay,
  secret,
  onDismiss,
}: {
  readonly i18n: I18n;
  readonly overlay: ApiKeysContext["overlay"];
  readonly secret: string;
  readonly onDismiss: () => void;
}) {
  return (
    <Card>
      <Text variant="titleMedium">{t("settings.apiKeys.secretTitle")}</Text>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("settings.apiKeys.secretBody")}
      </Text>
      <Text testID="api-key-secret-value" variant="row" numeric selectable>
        {secret}
      </Text>
      <View className="flex-row flex-wrap items-center gap-2">
        <Button
          testID="api-key-copy-secret"
          kind="filled"
          icon={Copy}
          label={t("common.action.copy")}
          onPress={() => forkFeatureEffect(copyApiKeySecret(overlay, t, secret))}
        />
        <Button
          testID="api-key-dismiss-secret"
          kind="outlined"
          label={t("settings.apiKeys.storedIt")}
          onPress={onDismiss}
        />
      </View>
    </Card>
  );
}

function ApiKeyCreateForm({
  draft,
  errorState,
  i18n,
  saving,
  onSubmit,
  onCancel,
}: {
  readonly draft: ApiKeyDraft;
  readonly errorState: FormErrorState;
  readonly i18n: I18n;
  readonly saving: boolean;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
}) {
  const { t } = i18n;
  const { name, setName, expiresOn, setExpiresOn, picker, setPicker } = draft;
  const hasAccess = Option.isSome(toAccessRequest(picker));
  const handleModeChange = (mode: AccessMode) => {
    if (mode === "custom") setPicker(ScopePicker.chooseCustom(picker));
    else setPicker(ScopePicker.choosePreset(picker, mode));
  };
  return (
    <Section title={t("settings.apiKeys.create")}>
      <Card>
        <TextField
          label={t("settings.apiKeys.name")}
          value={name}
          error={fieldErrorText(errorState, ["name"], i18n)}
          onChangeText={setName}
        />
        <DateField
          label={t("settings.apiKeys.expiry")}
          supporting={t("settings.apiKeys.noExpiry")}
          value={expiresOn}
          clearable
          error={fieldErrorText(errorState, ["expiresOn"], i18n)}
          onChange={setExpiresOn}
          testID="api-key-expiry"
        />
        <SegmentedChoice<AccessMode>
          label={t("settings.apiKeys.access")}
          value={picker.mode}
          choices={accessChoices(picker, t)}
          onChange={handleModeChange}
        />
        <Text variant="meta" color="onSurfaceVariant">
          {t("settings.apiKeys.cappedByRole")}
        </Text>

        {picker.mode === "custom" && (
          <CustomScopeChoices picker={picker} setPicker={setPicker} hasAccess={hasAccess} t={t} />
        )}

        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            testID="api-key-create-submit"
            kind="filled"
            icon={KeyRound}
            label={t("settings.apiKeys.create")}
            busy={saving}
            disabled={Str.trim(name) === "" || !hasAccess}
            onPress={onSubmit}
          />
          <Button kind="text" label={t("common.action.cancel")} onPress={onCancel} />
        </View>
      </Card>
    </Section>
  );
}

function accessChoices(
  picker: ScopePickerState,
  t: I18n["t"],
): ReadonlyArray<{
  readonly value: AccessMode;
  readonly label: string;
}> {
  return [
    ...(presetAvailable(picker, "read")
      ? [{ value: "read" as const, label: t("scopePicker.presetRead") }]
      : []),
    ...(presetAvailable(picker, "read_write")
      ? [{ value: "read_write" as const, label: t("scopePicker.presetReadWrite") }]
      : []),
    { value: "custom" as const, label: t("scopePicker.custom") },
  ];
}

function CustomScopeChoices({
  picker,
  setPicker,
  hasAccess,
  t,
}: {
  readonly picker: ScopePickerState;
  readonly setPicker: ApiKeyDraft["setPicker"];
  readonly hasAccess: boolean;
  readonly t: I18n["t"];
}) {
  return (
    <View className="gap-2 pt-1">
      <Text variant="meta" color="onSurfaceVariant">
        {t("scopePicker.writeImpliesRead")}
      </Text>
      {Arr.map(ScopePicker.rows(picker), (row) => (
        <View key={row.area} className="py-0.5">
          <SegmentedChoice<AreaLevel>
            label={t(`enum.scopeArea.${row.area}`)}
            value={row.level}
            choices={Arr.map(
              Arr.filter(
                AREA_LEVELS,
                (lvl) =>
                  lvl === "none" ||
                  (lvl === "read" && row.readEnabled) ||
                  (lvl === "write" && row.writeEnabled),
              ),
              (lvl) => ({
                value: lvl,
                label: t(`enum.accessLevel.${lvl}`),
              }),
            )}
            onChange={(level) => setPicker(ScopePicker.setArea(picker, row.area, level))}
          />
        </View>
      ))}
      {!hasAccess && (
        <Text variant="bodySmall" color="error">
          {t("scopePicker.emptyCustom")}
        </Text>
      )}
    </View>
  );
}

function ApiKeyList({
  remote,
  creatingOpen,
  revokingId,
  t,
  onOpen,
  onRevoke,
}: {
  readonly remote: ApiKeysContext["remote"];
  readonly creatingOpen: boolean;
  readonly revokingId: string | null;
  readonly t: I18n["t"];
  readonly onOpen: () => void;
  readonly onRevoke: (key: ApiKeyView) => void;
}) {
  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<ListSkeleton rows={3} showLeading={false} label={t("common.state.loading")} />}
    >
      {(keys) =>
        keys.length === 0 ? (
          <EmptyState
            title={t("settings.apiKeys.title")}
            body={t("settings.apiKeys.empty")}
            action={{ label: t("settings.apiKeys.create"), onPress: onOpen }}
          />
        ) : (
          <Section
            title={t("settings.apiKeys.title")}
            action={
              creatingOpen === true ? undefined : (
                <Button
                  testID="api-key-open-create"
                  kind="tonal"
                  icon={Plus}
                  label={t("settings.apiKeys.create")}
                  onPress={onOpen}
                />
              )
            }
          >
            {Arr.map(keys, (key) => (
              <ApiKeyCard
                key={key.id}
                apiKey={key}
                revoking={revokingId === key.id}
                t={t}
                onRevoke={onRevoke}
              />
            ))}
          </Section>
        )
      }
    </RemoteView>
  );
}

function ApiKeyCard({
  apiKey,
  revoking,
  t,
  onRevoke,
}: {
  readonly apiKey: ApiKeyView;
  readonly revoking: boolean;
  readonly t: I18n["t"];
  readonly onRevoke: (key: ApiKeyView) => void;
}) {
  const { locale } = useI18n();
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <View className="flex-1">
          <Text variant="titleSmall">{apiKey.name}</Text>
          <Text variant="meta" color="onSurfaceVariant" numeric>
            {apiKey.prefix}… · {apiKey.createdBy.name}
          </Text>
        </View>
        <Badge label={t(`enum.accessMode.${apiKey.access}`)} tone="info" />
      </View>
      <Text variant="meta" color="onSurfaceVariant">
        {t("common.field.created")}: {formatInstantDate({ locale, instant: apiKey.createdAt })} ·{" "}
        {t("common.field.lastUsed")}:{" "}
        {apiKey.lastUsedAt === null
          ? t("common.time.never")
          : formatInstantDate({ locale, instant: apiKey.lastUsedAt })}
        {apiKey.expiresAt === null
          ? ""
          : ` · ${t("common.field.expires")}: ${formatInstantDate({ locale, instant: apiKey.expiresAt })}`}
      </Text>
      <View className="flex-row flex-wrap items-center gap-2">
        <Button
          kind="text"
          icon={Trash2}
          label={t("common.action.revoke")}
          busy={revoking}
          onPress={() => onRevoke(apiKey)}
        />
      </View>
    </Card>
  );
}
