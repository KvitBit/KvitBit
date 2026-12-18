import { IssuingEntityPatch, type WorkspaceId, type WorkspaceView } from "@kvitbit/domain/contract";
import {
  describeError,
  ifMatchHeaders,
  inWorkspace,
  type Remote,
  type UiError,
} from "@kvitbit/ui-port/api";
import { applyAddressInputChange, formatDate, legalFormLabel } from "@kvitbit/ui-port/format";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi, useScopedStoreRemote } from "../../runtime/api-runtime";
import {
  Banner,
  Button,
  Card,
  FormSectionSkeleton,
  RemoteView,
  Section,
  Text,
  TextField,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { AutosaveStatus } from "../shared/autosave-status";
import {
  autosaveOutcomeFromError,
  type UseAutosaveResult,
  useAutosave,
  whileCurrent,
} from "../shared/use-autosave";
import { forkFeatureEffect } from "../ui-effect";
import {
  type AresFieldDiff,
  type AresLookupState,
  applyAresResult,
  aresAfterIcoEdit,
  aresIdle,
  aresSettled,
  aresStarted,
} from "./ares-lookup";
import { canEditWorkspaceSettings } from "./permissions";
import {
  type FormErrorState,
  fieldErrorText,
  formErrorFrom,
  noFormError,
} from "./settings-feedback";
import { type IssuingEntityData, parseWorkspaceView } from "./workspace-data";

/** Settings -> Business details (flow 10.1): Issuing Entity form + ARES refresh with diff preview. */
export function IssuingEntitySection() {
  const { t } = useI18n();
  const { workspace, reload: reloadWorkspaces } = useWorkspace();

  const editable = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const remote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store.lookup({ kind: "workspace", workspaceId: workspace.id, policy: "networkFirst" }),
      [workspace.id],
    ),
    workspaceId: workspace.id,
    collections: [],
  });

  const { draft, draftRef, setDraft, updateField, updateAddress } = useIssuingEntityDraft();
  const [revision, setRevision] = useState<number>(1);
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);
  const ares = useAresLookup(draft, setDraft);
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const { resetHydration } = useHydrateIssuingEntity(
    remote.state,
    draftRef,
    revisionRef,
    setDraft,
    setRevision,
    setErrorState,
  );

  const autosave = useIssuingEntityAutosave({
    workspaceId: workspace.id,
    editable,
    draftRef,
    revisionRef,
    setErrorState,
    onConfirmed: (value) => {
      const parsed = parseWorkspaceView(value);
      remote.set(value);
      setRevision(parsed.revision);
      ares.reset();
      reloadWorkspaces();
    },
  });

  const handleUpdateField: UpdateIssuingEntityField = (key, value) => {
    updateField(key, value);
    if (editable) autosave.markDirty("text");
  };

  const handleUpdateAddress: UpdateIssuingEntityAddress = (key, value) => {
    updateAddress(key, value);
    if (editable) autosave.markDirty("text");
  };

  const handleReload = () => {
    resetHydration();
    remote.reloadWith((store) =>
      store.lookup({ kind: "workspace", workspaceId: workspace.id, policy: "serverOnly" }),
    );
    autosave.markReloaded();
  };

  const handleApplyAres = () => {
    const applied = ares.apply();
    if (applied !== null) draftRef.current = applied;
    if (editable) autosave.commitNow();
    return applied;
  };

  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<FormSectionSkeleton fields={6} label={t("common.state.loading")} />}
    >
      {() => (
        <IssuingEntityForm
          draft={draft}
          editable={editable}
          errorState={errorState}
          autosave={autosave}
          ares={{ ...ares, apply: handleApplyAres }}
          updateField={handleUpdateField}
          updateAddress={handleUpdateAddress}
          onReload={handleReload}
        />
      )}
    </RemoteView>
  );
}

function useHydrateIssuingEntity(
  state: Remote<WorkspaceView, UiError>,
  draftRef: { current: IssuingEntityData | null },
  revisionRef: { current: number },
  setDraft: (next: IssuingEntityData | null) => void,
  setRevision: (rev: number) => void,
  setErrorState: (err: FormErrorState) => void,
) {
  const hydratedRef = useRef(false);
  const reloadingFromRef = useRef<WorkspaceView | null>(null);

  useEffect(() => {
    if (
      state._tag !== "Ready" ||
      state.refreshing ||
      hydratedRef.current ||
      state.value === reloadingFromRef.current
    )
      return;
    hydratedRef.current = true;
    reloadingFromRef.current = null;
    const parsed = parseWorkspaceView(state.value);
    draftRef.current = parsed.issuingEntity;
    revisionRef.current = parsed.revision;
    setDraft(parsed.issuingEntity);
    setRevision(parsed.revision);
    setErrorState(noFormError);
  }, [state, draftRef, revisionRef, setDraft, setRevision, setErrorState]);

  const resetHydration = () => {
    reloadingFromRef.current = state._tag === "Ready" ? state.value : null;
    hydratedRef.current = false;
  };

  return { resetHydration };
}

function useIssuingEntityAutosave({
  workspaceId,
  editable,
  draftRef,
  revisionRef,
  setErrorState,
  onConfirmed,
}: {
  readonly workspaceId: WorkspaceId;
  readonly editable: boolean;
  readonly draftRef: { readonly current: IssuingEntityData | null };
  readonly revisionRef: { current: number };
  readonly setErrorState: (error: FormErrorState) => void;
  readonly onConfirmed: (value: WorkspaceView) => void;
}) {
  const api = useApi();
  const i18n = useI18n();
  return useAutosave<IssuingEntityData | null, WorkspaceView>({
    mode: "blurOnly",
    adapter: {
      write: Effect.fnUntraced(function* (
        _payload: IssuingEntityData | null,
        isCurrent: () => boolean,
      ) {
        const current = draftRef.current;
        if (!editable || current === null) return { _tag: "Confirmed" as const };
        const publishError = whileCurrent(isCurrent)(setErrorState);
        publishError(noFormError);
        const result = yield* saveIssuingEntity(api, workspaceId, revisionRef.current, current);
        if (result._tag === "Ok") return { _tag: "Confirmed" as const, value: result.value };
        publishError(formErrorFrom(result.error, i18n));
        return autosaveOutcomeFromError(result.error);
      }),
    },
    getPayload: () => draftRef.current,
    onAcknowledged: (value) => {
      revisionRef.current = value.revision;
    },
    onConfirmed: (value) => {
      if (value !== undefined) onConfirmed(value);
    },
  });
}

type UpdateIssuingEntityField = <K extends keyof IssuingEntityData>(
  key: K,
  value: IssuingEntityData[K],
) => void;

type UpdateIssuingEntityAddress = (key: keyof IssuingEntityData["address"], value: string) => void;

function useIssuingEntityDraft() {
  const [draft, setDraft] = useState<IssuingEntityData | null>(null);
  const draftRef = useRef<IssuingEntityData | null>(null);
  draftRef.current = draft;

  const updateField: UpdateIssuingEntityField = (key, value) => {
    if (draftRef.current !== null) {
      draftRef.current = { ...draftRef.current, [key]: value };
    }
    setDraft((prev) => (prev === null ? prev : { ...prev, [key]: value }));
  };

  const updateAddress: UpdateIssuingEntityAddress = (key, value) => {
    if (draftRef.current !== null) {
      const pasted = applyAddressInputChange(draftRef.current.address, key, value, {
        defaultCountry: "CZ",
      });
      draftRef.current = {
        ...draftRef.current,
        address: pasted ?? { ...draftRef.current.address, [key]: value },
      };
    }
    setDraft((prev) => {
      if (prev === null) return prev;
      const pasted = applyAddressInputChange(prev.address, key, value, { defaultCountry: "CZ" });
      return {
        ...prev,
        address: pasted ?? { ...prev.address, [key]: value },
      };
    });
  };

  return { draft, draftRef, setDraft, updateField, updateAddress };
}

function IssuingEntityForm({
  draft,
  editable,
  errorState,
  autosave,
  ares,
  updateField,
  updateAddress,
  onReload,
}: {
  draft: IssuingEntityData | null;
  editable: boolean;
  errorState: FormErrorState;
  autosave: UseAutosaveResult;
  ares: ReturnType<typeof useAresLookup>;
  updateField: UpdateIssuingEntityField;
  updateAddress: UpdateIssuingEntityAddress;
  onReload: () => void;
}) {
  const i18n = useI18n();
  const { t, local } = i18n;
  if (draft === null) return null;
  const readOnly = !editable;

  return (
    <View className="gap-4">
      {readOnly && <Banner text={t("settings.readOnly")} tone="info" />}
      {errorState.banner !== null && (
        <Banner
          text={errorState.banner}
          tone="error"
          {...(errorState.staleRevision
            ? { action: { label: t("common.action.reload"), onPress: onReload } }
            : {})}
        />
      )}

      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("settings.issuingEntity.intro")}
      </Text>

      <AresLookupCard
        ico={draft.ico ?? ""}
        editable={editable}
        errorState={errorState}
        ares={ares}
        onBlur={autosave.flush}
        onChange={(value) => {
          updateField("ico", value);
          ares.editIco(value);
        }}
      />

      <Section title={t("settings.issuingEntity.title")}>
        <Card>
          <TextField
            label={t("common.field.name")}
            value={draft.name}
            disabled={readOnly}
            error={fieldErrorText(errorState, ["name"], i18n)}
            onChangeText={(value) => updateField("name", value)}
            onBlur={autosave.flush}
          />
          <TextField
            label={t("common.field.dic")}
            autoCapitalize="characters"
            value={draft.dic ?? ""}
            disabled={readOnly}
            error={fieldErrorText(errorState, ["dic"], i18n)}
            onChangeText={(value) => updateField("dic", value)}
            onBlur={autosave.flush}
          />
          <TextField
            label={t("settings.issuingEntity.registerEntry")}
            supporting={t("settings.issuingEntity.registerEntryHint")}
            value={draft.registerEntry ?? ""}
            disabled={readOnly}
            multiline
            error={fieldErrorText(errorState, ["registerEntry"], i18n)}
            onChangeText={(value) => updateField("registerEntry", value)}
            onBlur={autosave.flush}
          />
        </Card>
      </Section>

      <IssuingEntityAddressSection
        address={draft.address}
        readOnly={readOnly}
        errorState={errorState}
        updateAddress={updateAddress}
        onBlur={autosave.flush}
      />

      <Section
        title={local({
          cs: "Kontaktní údaje",
          en: "Contact details",
          pl: "Dane kontaktowe",
          sk: "Kontaktné údaje",
          uk: "Контактні дані",
          vi: "Thông tin liên hệ",
        })}
      >
        <Card>
          <TextField
            label={t("common.field.email")}
            value={draft.email ?? ""}
            disabled={readOnly}
            keyboardType="email-address"
            autoCapitalize="none"
            error={fieldErrorText(errorState, ["email"], i18n)}
            onChangeText={(value) => updateField("email", value)}
            onBlur={autosave.flush}
          />
          <TextField
            label={t("common.field.phone")}
            value={draft.phone ?? ""}
            disabled={readOnly}
            keyboardType="phone-pad"
            error={fieldErrorText(errorState, ["phone"], i18n)}
            onChangeText={(value) => updateField("phone", value)}
            onBlur={autosave.flush}
          />
          <TextField
            label={t("common.field.website")}
            value={draft.web ?? ""}
            disabled={readOnly}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            error={fieldErrorText(errorState, ["web"], i18n)}
            onChangeText={(value) => updateField("web", value)}
            onBlur={autosave.flush}
          />
        </Card>
      </Section>

      {editable && (
        <AutosaveStatus state={autosave.state} onRetry={autosave.retry} onReload={onReload} />
      )}
    </View>
  );
}

function IssuingEntityAddressSection({
  address,
  readOnly,
  errorState,
  updateAddress,
  onBlur,
}: {
  address: IssuingEntityData["address"];
  readOnly: boolean;
  errorState: FormErrorState;
  updateAddress: UpdateIssuingEntityAddress;
  onBlur: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <Section title={t("common.field.address")}>
      <Card>
        <TextField
          label={t("common.field.street")}
          value={address.street}
          disabled={readOnly}
          error={fieldErrorText(errorState, ["address", "street"], i18n)}
          onChangeText={(value) => updateAddress("street", value)}
          onBlur={onBlur}
        />
        <TextField
          label={t("common.field.city")}
          value={address.city}
          disabled={readOnly}
          error={fieldErrorText(errorState, ["address", "city"], i18n)}
          onChangeText={(value) => updateAddress("city", value)}
          onBlur={onBlur}
        />
        <TextField
          label={t("common.field.postalCode")}
          value={address.postalCode}
          disabled={readOnly}
          error={fieldErrorText(errorState, ["address", "postalCode"], i18n)}
          onChangeText={(value) => updateAddress("postalCode", value)}
          onBlur={onBlur}
        />
        <TextField
          label={t("common.field.country")}
          value={address.country}
          disabled={readOnly}
          autoCapitalize="characters"
          error={fieldErrorText(errorState, ["address", "country"], i18n)}
          onChangeText={(value) => updateAddress("country", value)}
          onBlur={onBlur}
        />
      </Card>
    </Section>
  );
}

function AresLookupCard({
  ico,
  editable,
  errorState,
  ares,
  onChange,
  onBlur,
}: {
  ico: string;
  editable: boolean;
  errorState: FormErrorState;
  ares: ReturnType<typeof useAresLookup>;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <Section title={t("common.field.ico")}>
      <Card>
        <TextField
          label={t("common.field.ico")}
          value={ico}
          disabled={!editable}
          keyboardType="number-pad"
          error={fieldErrorText(errorState, ["ico"], i18n)}
          onChangeText={onChange}
          onBlur={onBlur}
          action={
            editable ? (
              <Button
                testID="ares-refresh-button"
                kind="tonal"
                icon={RefreshCw}
                label={t("settings.issuingEntity.refreshAres")}
                busy={ares.state._tag === "LookingUp"}
                disabled={Str.trim(ico) === ""}
                onPress={ares.lookup}
              />
            ) : undefined
          }
        />

        <AresLookupFeedback ares={ares.state} onApply={ares.apply} onCancel={ares.reset} />
      </Card>
    </Section>
  );
}

function AresLookupFeedback({
  ares,
  onApply,
  onCancel,
}: {
  ares: AresLookupState;
  onApply: () => void;
  onCancel: () => void;
}) {
  const i18n = useI18n();
  const { local, locale } = i18n;
  if (ares._tag === "Failed") {
    return <Banner text={i18n.text(describeError(ares.error).text)} tone="error" />;
  }
  if (ares._tag !== "Found") return null;
  const { terminatedOn } = ares.result;
  const terminatedDate = terminatedOn === null ? null : formatDate({ locale, date: terminatedOn });
  return (
    <View className="gap-2 pt-2">
      {terminatedDate !== null && (
        <Banner
          tone="warning"
          text={local({
            cs: `Subjekt byl v ARES ukončen dne ${terminatedDate}.`,
            en: `Entity was terminated in ARES on ${terminatedDate}.`,
            pl: `Według ARES podmiot zakończył działalność ${terminatedDate}.`,
            sk: `Podľa ARES subjekt zanikol dňa ${terminatedDate}.`,
            uk: `Згідно з ARES, суб’єкт припинив діяльність ${terminatedDate}.`,
            vi: `Theo ARES, chủ thể đã chấm dứt hoạt động vào ngày ${terminatedDate}.`,
          })}
        />
      )}
      <AresDiffs diffs={ares.diffs} onApply={onApply} onCancel={onCancel} />
    </View>
  );
}

function AresDiffs({
  diffs,
  onApply,
  onCancel,
}: {
  diffs: ReadonlyArray<AresFieldDiff>;
  onApply: () => void;
  onCancel: () => void;
}) {
  const { t, local, locale } = useI18n();
  const diffValue = (field: AresFieldDiff["field"], value: string) =>
    field === "legalForm" ? (legalFormLabel(value, locale) ?? "—") : value;
  if (diffs.length === 0) {
    return (
      <Text variant="meta" color="onSurfaceVariant">
        {local({
          cs: "Údaje jsou aktuální podle ARES.",
          en: "Details already match ARES.",
          pl: "Dane są już zgodne z ARES.",
          sk: "Údaje sú aktuálne podľa ARES.",
          uk: "Дані вже відповідають ARES.",
          vi: "Thông tin đã khớp với ARES.",
        })}
      </Text>
    );
  }
  return (
    <>
      <Text variant="titleSmall">
        {local({
          cs: "Změny z ARES",
          en: "Changes from ARES",
          pl: "Zmiany z ARES",
          sk: "Zmeny z ARES",
          uk: "Зміни з ARES",
          vi: "Thay đổi từ ARES",
        })}
      </Text>
      {Arr.map(diffs, (diff) => (
        <View key={diff.field} className="gap-0.5">
          <Text variant="labelSmall" color="onSurfaceVariant">
            {diffFieldLabel(diff.field, t, local)}
          </Text>
          <Text variant="meta" color="onSurfaceVariant">
            {diffValue(diff.field, diff.before) || "—"} → {diffValue(diff.field, diff.after)}
          </Text>
        </View>
      ))}
      <View className="flex-row flex-wrap items-center gap-2">
        <Button
          testID="ares-apply-button"
          kind="filled"
          label={t("common.action.apply")}
          onPress={onApply}
        />
        <Button kind="text" label={t("common.action.cancel")} onPress={onCancel} />
      </View>
    </>
  );
}

const diffFieldLabel = (
  field: AresFieldDiff["field"],
  t: ReturnType<typeof useI18n>["t"],
  local: ReturnType<typeof useI18n>["local"],
): string => {
  switch (field) {
    case "name":
      return t("common.field.name");
    case "dic":
      return t("common.field.dic");
    case "street":
      return t("common.field.street");
    case "city":
      return t("common.field.city");
    case "postalCode":
      return t("common.field.postalCode");
    case "country":
      return t("common.field.country");
    case "legalForm":
      return local({
        cs: "Právní forma",
        en: "Legal form",
        pl: "Forma prawna",
        sk: "Právna forma",
        uk: "Організаційно-правова форма",
        vi: "Loại hình pháp lý",
      });
    case "registerEntry":
      return t("settings.issuingEntity.registerEntry");
  }
};

function useAresLookup(
  draft: IssuingEntityData | null,
  setDraft: (draft: IssuingEntityData) => void,
) {
  const api = useApi();
  const [ares, setAres] = useState<AresLookupState>(aresIdle);

  const handleAresLookup = Effect.fn("issuing-entity-section.handleAresLookup")(function* () {
    if (draft === null) return;
    const ico = Str.trim(draft.ico ?? "");
    if (ico === "") return;
    setAres(aresStarted(ico));
    const result = yield* Effect.promise(() =>
      api.run((client) => client.registry.lookupCompany({ params: { ico } })),
    );
    setAres((current) => {
      if (current._tag !== "LookingUp" || current.ico !== ico) return current;
      return aresSettled(ico, draft, result);
    });
  });

  const handleApplyAres = (): IssuingEntityData | null => {
    if (draft === null || ares._tag !== "Found") return null;
    const applied = applyAresResult(draft, ares.result);
    setDraft(applied);
    setAres({ _tag: "Applied", ico: ares.ico });
    return applied;
  };

  return {
    state: ares,
    lookup: () => forkFeatureEffect(handleAresLookup()),
    apply: handleApplyAres,
    reset: () => setAres(aresIdle),
    editIco: (value: string) => setAres((prev) => aresAfterIcoEdit(prev, value)),
  };
}

function saveIssuingEntity(
  api: ApiRunner,
  workspaceId: WorkspaceId,
  revision: number,
  draft: IssuingEntityData,
) {
  const payload = issuingEntityPatch(draft);
  return Effect.promise(() =>
    api.run((client) =>
      client.workspace.updateIssuingEntity({
        params: inWorkspace(workspaceId),
        headers: ifMatchHeaders(revision),
        payload,
      }),
    ),
  );
}

function issuingEntityPatch(draft: IssuingEntityData) {
  const trimOptional = (value: string | null) => Str.trim(value ?? "") || null;
  return IssuingEntityPatch.make({
    name: Str.trim(draft.name),
    ico: trimOptional(draft.ico),
    dic: trimOptional(draft.dic),
    address: {
      street: Str.trim(draft.address.street),
      city: Str.trim(draft.address.city),
      postalCode: Str.trim(draft.address.postalCode),
      country: Str.trim(draft.address.country) || "CZ",
    },
    legalForm: trimOptional(draft.legalForm),
    registerEntry: trimOptional(draft.registerEntry),
    email: trimOptional(draft.email),
    phone: trimOptional(draft.phone),
    web: trimOptional(draft.web),
  });
}
