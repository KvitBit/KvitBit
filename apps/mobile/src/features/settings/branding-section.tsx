import type { AccountPreferencesPatch } from "@kvitbit/api-contract";
import {
  type BrandingView,
  DEFAULT_THEME_PRESET,
  Hex,
  type ThemeContrast,
  type ThemeMode,
  type ThemePresetId,
  type ThemeSource,
  type ThemeStyle,
} from "@kvitbit/api-contract";
import type {
  BrandingImage,
  BrandingPatch,
  Locale,
  PdfTemplate,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { inWorkspace, type UiError } from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import {
  contrastNameText,
  modeNameText,
  PRESET_IDS,
  PresetDefinitions,
  presetNameText,
  styleNameText,
} from "@kvitbit/ui-port/theme";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import Check from "lucide-react-native/icons/check";
import Trash2 from "lucide-react-native/icons/trash";
import Upload from "lucide-react-native/icons/upload";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import type { I18n, LocalCopy } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import type { RemoteHandle, StoreRemoteHandle } from "../../runtime/api-runtime";
import {
  type ApiRunner,
  unwrapWritten,
  useApi,
  useScopedStoreRemote,
  useStoreChanges,
  useStoreRemote,
} from "../../runtime/api-runtime";
import { useAppTheme, useTheme } from "../../theme/theme-provider";
import {
  Badge,
  Banner,
  BrandingSkeleton,
  Button,
  Card,
  cn,
  defaultPdfAccentColor,
  LocaleSelect,
  RemoteView,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { AutosaveStatus } from "../shared/autosave-status";
import { autosaveOutcomeFromError, useAutosave, whileCurrent } from "../shared/use-autosave";
import { forkFeatureEffect } from "../ui-effect";
import { BrandingImageThumb, BrandingPdfPreview } from "./branding-preview";
import { canEditWorkspaceSettings } from "./permissions";
import { pickBrandingImage, uploadBrandingImage } from "./platform-helpers";
import {
  type FormErrorState,
  fieldErrorText,
  formErrorFrom,
  noFormError,
} from "./settings-feedback";

const PDF_TEMPLATES: ReadonlyArray<PdfTemplate> = ["classic", "modern_minimal"];
const THEME_MODES: ReadonlyArray<ThemeMode> = ["system", "light", "dark"];
const THEME_STYLES: ReadonlyArray<ThemeStyle> = ["elegant", "cozy"];
const THEME_CONTRASTS: ReadonlyArray<ThemeContrast> = ["standard", "medium", "high"];

const HEX_RE = /^#[0-9A-Fa-f]{6}$/;

const parseHex = (value: string): Hex | undefined =>
  HEX_RE.test(value) ? Hex.make(value) : undefined;

const activePresetId = (source: ThemeSource | null): ThemePresetId | null => {
  if (source === null) return DEFAULT_THEME_PRESET;
  return source._tag === "Preset" ? source.id : null;
};

/**
 * Settings -> Branding & Appearance (flow 10.4 + DESIGN.md theme controls):
 * - Workspace branding: logo/stamp upload & removal, PDF template, accent color, footer text,
 *   6 Material 3 presets (graphite_atelier default) or custom hex seed.
 * - Personal app appearance: Elegant/Cozy style, light/dark/system mode, standard/medium/high
 *   contrast, Android Monet dynamic color toggle (useAppTheme), language picker over every Locale (useI18n).
 */
export function BrandingSection() {
  const { workspace } = useWorkspace();
  const { t } = useI18n();
  const editable = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const remote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store.lookup({ kind: "branding", workspaceId: workspace.id, policy: "networkFirst" }),
      [workspace.id],
    ),
    workspaceId: workspace.id,
    collections: [],
  });
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);

  const form = useBrandingForm(workspace.id, editable, remote, setErrorState);
  const images = useBrandingImages(workspace.id, editable, remote.reload, setErrorState);

  return (
    <View className="gap-4">
      <PersonalAppearanceSection />
      <RemoteView
        state={remote.state}
        onRetry={remote.reload}
        loading={<BrandingSkeleton label={t("common.state.loading")} />}
      >
        {(branding) => (
          <View className="gap-4">
            {!editable && <Banner text={t("settings.readOnly")} tone="info" />}
            {errorState.banner !== null && (
              <Banner
                text={errorState.banner}
                tone="error"
                {...(errorState.staleRevision
                  ? { action: { label: t("common.action.reload"), onPress: form.onReload } }
                  : {})}
              />
            )}

            <WorkspaceThemeSection form={form} editable={editable} />
            <BrandingForm
              workspaceId={workspace.id}
              branding={branding}
              form={form}
              images={images}
              editable={editable}
              errorState={errorState}
            />
          </View>
        )}
      </RemoteView>
    </View>
  );
}

function writeAccountPreferences(
  api: ApiRunner,
  current: {
    readonly revision: number;
    readonly theme: {
      readonly mode: ThemeMode;
      readonly style: ThemeStyle;
      readonly contrast: ThemeContrast;
      readonly dynamicColor: boolean;
      readonly source: ThemeSource | null;
    };
  },
  next: {
    readonly locale?: Locale | undefined;
    readonly mode: ThemeMode;
    readonly style: ThemeStyle;
    readonly contrast: ThemeContrast;
    readonly dynamicColor: boolean;
  },
) {
  return Effect.promise(() =>
    saveAccountPreferences(api, current.revision, {
      locale: next.locale,
      theme: {
        ...current.theme,
        mode: next.mode,
        style: next.style,
        contrast: next.contrast,
        dynamicColor: next.dynamicColor,
      },
    }),
  ).pipe(
    Effect.map((result) =>
      result._tag === "Ok"
        ? ({ _tag: "Confirmed", value: result.value } as const)
        : autosaveOutcomeFromError(result.error),
    ),
  );
}

function useSyncAccountPreferences() {
  const api = useApi();
  const { setLocale } = useI18n();
  const appTheme = useAppTheme();
  const prefsRemote = useStoreRemote(
    useCallback(
      (store: LocalStoreService) => store.lookup({ kind: "preferences", policy: "networkFirst" }),
      [],
    ),
  );
  useStoreChanges({ filter: undefined, onChange: prefsRemote.reload });
  const prefsRef = useRef(prefsRemote.state._tag === "Ready" ? prefsRemote.state.value : null);
  syncPrefsRef(prefsRef, prefsRemote.state);

  const pendingRef = useRef<{
    readonly locale?: Locale | undefined;
    readonly mode: ThemeMode;
    readonly style: ThemeStyle;
    readonly contrast: ThemeContrast;
    readonly dynamicColor: boolean;
  }>({ ...appTheme.preference });

  const autosave = useAutosave({
    adapter: {
      write: () => {
        const current = prefsRef.current;
        return current === null
          ? Effect.succeed({ _tag: "Confirmed" as const })
          : writeAccountPreferences(api, current, pendingRef.current);
      },
    },
    getPayload: () => pendingRef.current,
    onAcknowledged: (value) => {
      prefsRef.current = value;
    },
    onConfirmed: (value) => {
      if (value === undefined) return;
      prefsRemote.set(value);
    },
  });

  const syncAccountPreferences = (patch: AccountPreferencePatch) => {
    const nextPref = applyLocalPreferencePatch(appTheme, setLocale, patch);
    pendingRef.current = { ...nextPref, locale: patch.locale ?? pendingRef.current.locale };
    if (prefsRef.current !== null) autosave.markDirty("discrete");
  };

  const onReload = () => {
    prefsRef.current = null;
    prefsRemote.reloadWith((store) => store.lookup({ kind: "preferences", policy: "serverOnly" }));
    autosave.markReloaded();
  };

  return { syncAccountPreferences, autosave, onReload };
}

interface AccountPreferencePatch {
  readonly locale?: Locale;
  readonly mode?: ThemeMode;
  readonly style?: ThemeStyle;
  readonly contrast?: ThemeContrast;
  readonly dynamicColor?: boolean;
}

function syncPrefsRef<T extends { readonly revision: number }>(
  ref: { current: T | null },
  state: RemoteHandle<T>["state"],
) {
  if (state._tag !== "Ready") return;
  if (ref.current === null || state.value.revision > ref.current.revision) {
    ref.current = state.value;
  }
}

function applyLocalPreferencePatch(
  appTheme: ReturnType<typeof useAppTheme>,
  setLocale: (locale: Locale) => void,
  patch: AccountPreferencePatch,
) {
  const nextPref = {
    ...appTheme.preference,
    mode: patch.mode ?? appTheme.preference.mode,
    style: patch.style ?? appTheme.preference.style,
    contrast: patch.contrast ?? appTheme.preference.contrast,
    dynamicColor: patch.dynamicColor ?? appTheme.preference.dynamicColor,
  };
  if (
    patch.mode !== undefined ||
    patch.style !== undefined ||
    patch.contrast !== undefined ||
    patch.dynamicColor !== undefined
  ) {
    appTheme.setPreference(nextPref);
  }
  if (patch.locale !== undefined) setLocale(patch.locale);
  return nextPref;
}

function PersonalAppearanceSection() {
  const { t, text, locale, local } = useI18n();
  const appTheme = useAppTheme();
  const { syncAccountPreferences, autosave, onReload } = useSyncAccountPreferences();
  return (
    <Section title={t("account.appearance.title")}>
      <Card>
        <SegmentedChoice<ThemeStyle>
          label={t("account.appearance.style")}
          value={appTheme.preference.style}
          choices={Arr.map(THEME_STYLES, (s) => ({
            value: s,
            label: text(styleNameText(s)),
          }))}
          onChange={(style) => syncAccountPreferences({ style })}
        />
        <Text variant="meta" color="onSurfaceVariant">
          {t(`enum.themeStyleHint.${appTheme.preference.style}`)}
        </Text>

        <SegmentedChoice<ThemeMode>
          label={t("account.appearance.mode")}
          value={appTheme.preference.mode}
          choices={Arr.map(THEME_MODES, (m) => ({
            value: m,
            label: text(modeNameText(m)),
          }))}
          onChange={(mode) => syncAccountPreferences({ mode })}
        />

        <SegmentedChoice<ThemeContrast>
          label={t("account.appearance.contrast")}
          value={appTheme.preference.contrast}
          choices={Arr.map(THEME_CONTRASTS, (c) => ({
            value: c,
            label: text(contrastNameText(c)),
          }))}
          onChange={(contrast) => syncAccountPreferences({ contrast })}
        />

        <SwitchRow
          label={t("account.appearance.dynamicColor")}
          description={
            appTheme.dynamicAvailable
              ? t("account.appearance.dynamicColorHint")
              : `${t("account.appearance.dynamicColorHint")} (${local({ cs: "na tomto zařízení nedostupné", en: "not available on this device", pl: "niedostępne na tym urządzeniu", sk: "na tomto zariadení nedostupné", uk: "недоступно на цьому пристрої", vi: "không khả dụng trên thiết bị này" })})`
          }
          value={appTheme.preference.dynamicColor}
          disabled={!appTheme.dynamicAvailable}
          onChange={(dynamicColor) => syncAccountPreferences({ dynamicColor })}
        />

        <LocaleSelect
          label={t("account.profile.language")}
          value={locale}
          testID="branding-language"
          onChange={(nextLocale) => syncAccountPreferences({ locale: nextLocale })}
        />
        <AutosaveStatus state={autosave.state} onRetry={autosave.retry} onReload={onReload} />
      </Card>

      <Card>
        <Text variant="labelMedium" color="onSurfaceVariant">
          {t("account.appearance.preview")}
        </Text>
        <View className="flex-row flex-wrap items-center gap-1">
          <Text variant="titleSmall" className="flex-1">
            {t("account.appearance.sampleCard")}
          </Text>
          <Badge label={t("enum.badge.paid")} tone="success" />
          <Badge label={t("enum.badge.proforma")} tone="proforma" />
          <Badge label={t("enum.badge.overdue")} tone="warning" />
        </View>
      </Card>
    </Section>
  );
}

function useBrandingForm(
  workspaceId: WorkspaceId,
  editable: boolean,
  remote: StoreRemoteHandle<BrandingView, UiError>,
  setErrorState: (error: FormErrorState) => void,
) {
  const [pdfTemplate, setPdfTemplateState] = useState<PdfTemplate>("classic");
  const [accentColor, setAccentColorState] = useState(defaultPdfAccentColor);
  const [footerText, setFooterTextState] = useState("");
  const [themeSource, setThemeSourceState] = useState<ThemeSource | null>(null);
  const [customSeed, setCustomSeed] = useState("");
  const [revision, setRevision] = useState<number>(1);
  const stateRef = useRef({ pdfTemplate, accentColor, footerText, themeSource, revision });
  stateRef.current = { pdfTemplate, accentColor, footerText, themeSource, revision };
  const hydratedRef = useRef(false);
  const reloadingFromRef = useRef<BrandingView | null>(null);

  useEffect(() => {
    if (
      remote.state._tag !== "Ready" ||
      remote.state.refreshing ||
      hydratedRef.current ||
      remote.state.value === reloadingFromRef.current
    )
      return;
    hydratedRef.current = true;
    reloadingFromRef.current = null;
    const b = remote.state.value;
    setPdfTemplateState(b.pdfTemplate);
    setAccentColorState(b.accentColor);
    setFooterTextState(b.footerText ?? "");
    setThemeSourceState(b.theme);
    setCustomSeed(b.theme?._tag === "Seed" ? b.theme.seed : "");
    setRevision(b.revision);
    setErrorState(noFormError);
  }, [remote.state, setErrorState]);

  const autosave = useBrandingAutosave({
    workspaceId,
    editable,
    stateRef,
    remote,
    setRevision,
    setErrorState,
  });

  const setPdfTemplate = (next: PdfTemplate) => {
    stateRef.current = { ...stateRef.current, pdfTemplate: next };
    setPdfTemplateState(next);
    if (editable) autosave.markDirty("discrete");
  };
  const setAccentColor = (next: string) => {
    stateRef.current = { ...stateRef.current, accentColor: next };
    setAccentColorState(next);
    if (editable) autosave.markDirty("text");
  };
  const setFooterText = (next: string) => {
    stateRef.current = { ...stateRef.current, footerText: next };
    setFooterTextState(next);
    if (editable) autosave.markDirty("text");
  };
  const setThemeSource = (next: ThemeSource | null) => {
    stateRef.current = { ...stateRef.current, themeSource: next };
    setThemeSourceState(next);
    if (editable) autosave.markDirty("discrete");
  };

  return {
    pdfTemplate,
    setPdfTemplate,
    accentColor,
    setAccentColor,
    footerText,
    setFooterText,
    themeSource,
    setThemeSource,
    customSeed,
    setCustomSeed,
    autosave,
    onReload: () => {
      reloadingFromRef.current = remote.state._tag === "Ready" ? remote.state.value : null;
      hydratedRef.current = false;
      remote.reloadWith((store) =>
        store.lookup({ kind: "branding", workspaceId, policy: "serverOnly" }),
      );
      autosave.markReloaded();
    },
  };
}

function useBrandingAutosave({
  workspaceId,
  editable,
  stateRef,
  remote,
  setRevision,
  setErrorState,
}: {
  readonly workspaceId: WorkspaceId;
  readonly editable: boolean;
  readonly stateRef: {
    current: {
      readonly pdfTemplate: PdfTemplate;
      readonly accentColor: string;
      readonly footerText: string;
      readonly themeSource: ThemeSource | null;
      readonly revision: number;
    };
  };
  readonly remote: StoreRemoteHandle<BrandingView, UiError>;
  readonly setRevision: (revision: number) => void;
  readonly setErrorState: (error: FormErrorState) => void;
}) {
  const api = useApi();
  const i18n = useI18n();
  return useAutosave<typeof stateRef.current, BrandingView>({
    adapter: {
      write: Effect.fnUntraced(function* (
        _payload: typeof stateRef.current,
        isCurrent: () => boolean,
      ) {
        if (!editable) return { _tag: "Confirmed" as const };
        const publishError = whileCurrent(isCurrent)(setErrorState);
        publishError(noFormError);
        const cur = stateRef.current;
        const payload: BrandingPatch = {
          pdfTemplate: cur.pdfTemplate,
          accentColor: parseHex(Str.trim(cur.accentColor)),
          footerText: Str.trim(cur.footerText) || null,
          theme: cur.themeSource,
        };
        const result = yield* updateBranding(api, workspaceId, cur.revision, payload);
        if (result._tag === "Ok") return { _tag: "Confirmed" as const, value: result.value };
        publishError(formErrorFrom(result.error, i18n));
        return autosaveOutcomeFromError(result.error);
      }),
    },
    getPayload: () => stateRef.current,
    validate: () => {
      const trimmed = Str.trim(stateRef.current.accentColor);
      return { valid: trimmed === "" || HEX_RE.test(trimmed) };
    },
    onAcknowledged: (value) => {
      stateRef.current = { ...stateRef.current, revision: value.revision };
    },
    onConfirmed: (value) => {
      if (value === undefined) return;
      remote.set(value);
      setRevision(value.revision);
    },
  });
}

function saveAccountPreferences(
  api: ApiRunner,
  expectedRevision: number,
  payload: AccountPreferencesPatch,
) {
  return api.store((store) =>
    store
      .write("account.updatePreferences", { expectedRevision, payload })
      .pipe(Effect.flatMap(unwrapWritten({ store, scope: { _tag: "Account" } }))),
  );
}

function updateBranding(
  api: ApiRunner,
  workspaceId: WorkspaceId,
  revision: number,
  payload: BrandingPatch,
) {
  return Effect.promise(() =>
    api.store((store) =>
      store
        .write("branding.updateBranding", {
          workspaceId,
          expectedRevision: revision,
          payload,
        })
        .pipe(Effect.flatMap(unwrapWritten({ store, scope: { _tag: "Workspace", workspaceId } }))),
    ),
  );
}

const brandingImageCopy = {
  tooLarge: {
    cs: "Obrázek je příliš velký (max. 2 MB).",
    en: "Image is too large (max 2 MB).",
    pl: "Obraz jest za duży (maks. 2 MB).",
    sk: "Obrázok je príliš veľký (max. 2 MB).",
    uk: "Зображення завелике (макс. 2 МБ).",
    vi: "Hình ảnh quá lớn (tối đa 2 MB).",
  },
  pickerUnavailable: {
    cs: "Výběr obrázku není dostupný.",
    en: "Image picker is unavailable.",
    pl: "Wybór obrazu jest niedostępny.",
    sk: "Výber obrázka nie je dostupný.",
    uk: "Вибір зображення недоступний.",
    vi: "Không thể chọn hình ảnh.",
  },
} satisfies Readonly<Record<string, LocalCopy>>;

function useBrandingImages(
  workspaceId: WorkspaceId,
  editable: boolean,
  reload: () => void,
  setErrorState: (error: FormErrorState) => void,
) {
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();
  const [uploadingImage, setUploadingImage] = useState<BrandingImage | null>(null);
  const handleUploadImage = Effect.fn("branding-section.handleUploadImage")(function* (
    kind: BrandingImage,
  ) {
    if (!editable) return;
    const picked = yield* pickBrandingImage();
    if (picked._tag === "Cancelled") return;
    if (picked._tag === "Invalid") {
      overlay.toast(invalidBrandingImageMessage(picked.reason, i18n));
      return;
    }
    setUploadingImage(kind);
    setErrorState(noFormError);
    const result = yield* uploadBrandingImage({
      origin: api.origin,
      credentials: api.credentials,
      workspaceId,
      image: kind,
      file: picked.file,
    });
    setUploadingImage(null);
    applyImageMutationResult(result, {
      reload,
      setErrorState,
      overlay,
      i18n,
      savedKey: "common.toast.saved",
    });
  });

  const handleRemoveImage = Effect.fn("branding-section.handleRemoveImage")(function* (
    kind: BrandingImage,
  ) {
    if (!editable) return;
    setUploadingImage(kind);
    setErrorState(noFormError);
    const result = yield* Effect.promise(() =>
      api.run((client) =>
        client.branding.removeImage({ params: inWorkspace(workspaceId, { image: kind }) }),
      ),
    );
    setUploadingImage(null);
    applyImageMutationResult(result, {
      reload,
      setErrorState,
      overlay,
      i18n,
      savedKey: "common.toast.deleted",
    });
  });

  return { uploadingImage, handleUploadImage, handleRemoveImage };
}

function applyImageMutationResult(
  result: { readonly _tag: "Ok" } | { readonly _tag: "Err"; readonly error: UiError },
  deps: {
    readonly reload: () => void;
    readonly setErrorState: (error: FormErrorState) => void;
    readonly overlay: ReturnType<typeof useOverlay>;
    readonly i18n: I18n;
    readonly savedKey: "common.toast.saved" | "common.toast.deleted";
  },
) {
  if (result._tag === "Ok") {
    deps.reload();
    deps.overlay.toast(deps.i18n.t(deps.savedKey));
    return;
  }
  deps.setErrorState(formErrorFrom(result.error, deps.i18n));
}

function invalidBrandingImageMessage(
  reason: "type" | "size" | "unavailable",
  { t, local }: I18n,
): string {
  if (reason === "size") return local(brandingImageCopy.tooLarge);
  if (reason === "type") return t("settings.branding.uploadHint");
  return local(brandingImageCopy.pickerUnavailable);
}

interface BrandingFormProps {
  readonly form: ReturnType<typeof useBrandingForm>;
  readonly editable: boolean;
}

function WorkspaceThemeSection({ form, editable }: BrandingFormProps) {
  const { t } = useI18n();
  const { themeSource, setThemeSource, customSeed, setCustomSeed } = form;
  const selectedPreset = activePresetId(themeSource);
  const selectPreset = (presetId: ThemePresetId) => {
    setThemeSource(presetId === DEFAULT_THEME_PRESET ? null : { _tag: "Preset", id: presetId });
    setCustomSeed("");
  };
  return (
    <Section title={t("settings.branding.workspaceTheme")}>
      <Card>
        <Text variant="meta" color="onSurfaceVariant">
          {t("settings.branding.workspaceThemeHint")}
        </Text>
        <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-2">
          {Arr.map(PRESET_IDS, (presetId) => (
            <ThemePreset
              key={presetId}
              presetId={presetId}
              selected={selectedPreset === presetId}
              editable={editable}
              onSelect={selectPreset}
            />
          ))}
        </View>

        <TextField
          label={t("account.appearance.seed")}
          supporting={t("account.appearance.seedHint")}
          value={customSeed}
          placeholder="#1D4ED8"
          disabled={!editable}
          autoCapitalize="characters"
          onChangeText={(value) => {
            setCustomSeed(value);
            const seed = parseHex(Str.trim(value));
            if (seed !== undefined) {
              setThemeSource({ _tag: "Seed", seed });
            }
          }}
        />
      </Card>
    </Section>
  );
}

function BrandingForm({
  workspaceId,
  branding,
  form,
  images,
  editable,
  errorState,
}: BrandingFormProps & {
  readonly workspaceId: WorkspaceId;
  readonly branding: BrandingView;
  readonly images: ReturnType<typeof useBrandingImages>;
  readonly errorState: FormErrorState;
}) {
  const i18n = useI18n();
  const { t, local } = i18n;
  const {
    pdfTemplate,
    setPdfTemplate,
    accentColor,
    setAccentColor,
    footerText,
    setFooterText,
    autosave,
    onReload,
  } = form;
  const trimmedAccent = Str.trim(accentColor);
  const invalidAccent = trimmedAccent !== "" && !HEX_RE.test(trimmedAccent);
  return (
    <>
      <Section title={t("settings.branding.title")}>
        <Card>
          <BrandingImageRow
            workspaceId={workspaceId}
            kind="logo"
            image={branding.logo}
            images={images}
            editable={editable}
          />
          <BrandingImageRow
            workspaceId={workspaceId}
            kind="stamp"
            image={branding.stamp}
            images={images}
            editable={editable}
          />
          <SegmentedChoice<PdfTemplate>
            label={t("settings.branding.defaultTemplate")}
            value={pdfTemplate}
            choices={Arr.map(PDF_TEMPLATES, (tpl) => ({
              value: tpl,
              label: t(`enum.pdfTemplate.${tpl}`),
            }))}
            onChange={(tpl) => {
              if (editable) setPdfTemplate(tpl);
            }}
          />

          <TextField
            label={t("settings.branding.accent")}
            value={accentColor}
            disabled={!editable}
            autoCapitalize="characters"
            error={
              invalidAccent
                ? local({
                    cs: "Zadejte hex barvu (#RRGGBB).",
                    en: "Enter a hex color (#RRGGBB).",
                    pl: "Podaj kolor w formacie hex (#RRGGBB).",
                    sk: "Zadajte farbu v hex formáte (#RRGGBB).",
                    uk: "Введіть колір у форматі hex (#RRGGBB).",
                    vi: "Nhập màu dạng hex (#RRGGBB).",
                  })
                : fieldErrorText(errorState, ["accentColor"], i18n)
            }
            onChangeText={setAccentColor}
          />

          <TextField
            label={t("settings.branding.footer")}
            value={footerText}
            disabled={!editable}
            multiline
            maxLength={500}
            error={fieldErrorText(errorState, ["footerText"], i18n)}
            onChangeText={setFooterText}
          />
        </Card>
      </Section>

      {editable && (
        <AutosaveStatus state={autosave.state} onRetry={autosave.retry} onReload={onReload} />
      )}

      <BrandingPdfPreview workspaceId={workspaceId} branding={branding} />
    </>
  );
}

function ThemePreset({
  presetId,
  editable,
  selected,
  onSelect,
}: {
  readonly presetId: ThemePresetId;
  readonly editable: boolean;
  readonly selected: boolean;
  readonly onSelect: (presetId: ThemePresetId) => void;
}) {
  const { text } = useI18n();
  const theme = useTheme();
  const def = PresetDefinitions[presetId];
  return (
    <Pressable
      testID={`theme-preset-${presetId}`}
      accessibilityRole="radio"
      accessibilityState={{ selected, disabled: !editable }}
      disabled={!editable}
      onPress={() => onSelect(presetId)}
      className={cn(
        "min-h-12 flex-row items-center gap-2 rounded-control px-3 py-1",
        selected
          ? "border-2 border-primary bg-secondary-container"
          : "border border-outline-variant bg-surface",
        !editable && "opacity-60",
      )}
    >
      <View
        className="size-5.5 items-center justify-center rounded-full border border-outline-variant"
        style={{ backgroundColor: def.swatch }}
      >
        {selected && <Check size={14} color={theme.colors.onPrimary} />}
      </View>
      <Text
        variant="labelMedium"
        color={selected ? "onSecondaryContainer" : "onSurface"}
        numberOfLines={1}
      >
        {text(presetNameText(presetId))}
      </Text>
    </Pressable>
  );
}

function BrandingImageRow({
  workspaceId,
  kind,
  image,
  images,
  editable,
}: {
  readonly workspaceId: WorkspaceId;
  readonly kind: BrandingImage;
  readonly image: BrandingView[BrandingImage];
  readonly images: ReturnType<typeof useBrandingImages>;
  readonly editable: boolean;
}) {
  const { t } = useI18n();
  const { uploadingImage, handleUploadImage, handleRemoveImage } = images;
  const busy = uploadingImage === kind;
  return (
    <View className="flex-row flex-wrap items-center gap-2 py-1">
      <BrandingImageThumb workspaceId={workspaceId} kind={kind} image={image} />
      <View className="flex-1">
        <Text variant="row">{t(`settings.branding.${kind}`)}</Text>
        <Text variant="meta" color="onSurfaceVariant">
          {image === null ? t("settings.branding.uploadHint") : image.contentType}
        </Text>
      </View>
      {editable && (
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            testID={`branding-${kind}-upload`}
            kind="tonal"
            icon={Upload}
            label={t("common.action.upload")}
            busy={busy}
            onPress={() => forkFeatureEffect(handleUploadImage(kind))}
          />
          {image !== null && (
            <Button
              kind="text"
              icon={Trash2}
              label={t("common.action.remove")}
              busy={busy}
              onPress={() => forkFeatureEffect(handleRemoveImage(kind))}
            />
          )}
        </View>
      )}
    </View>
  );
}
