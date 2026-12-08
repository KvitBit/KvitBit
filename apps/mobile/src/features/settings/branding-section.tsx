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
import { inWorkspace } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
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
import { Check, Trash2, Upload } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import type { LocalCopy } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import type { RemoteHandle } from "../../runtime/api-runtime";
import { type ApiRunner, unwrapWritten, useApi, useRemote } from "../../runtime/api-runtime";
import { useAppTheme, useTheme } from "../../theme/theme-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  cn,
  FormSectionSkeleton,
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
  const remote = useRemote(
    useCallback(
      (client: OnlineClient) => client.branding.getBranding({ params: inWorkspace(workspace.id) }),
      [workspace.id],
    ),
  );
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);

  const form = useBrandingForm(workspace.id, editable, remote, setErrorState);
  const images = useBrandingImages(workspace.id, editable, remote.reload, setErrorState);

  return (
    <View className="gap-4">
      <PersonalAppearanceSection />
      <RemoteView
        state={remote.state}
        onRetry={remote.reload}
        loading={<FormSectionSkeleton fields={4} label={t("common.state.loading")} />}
      >
        {(branding) => (
          <View className="gap-4">
            {!editable && <Banner text={t("settings.readOnly")} tone="info" />}
            {errorState.banner !== null && (
              <Banner
                text={errorState.banner}
                tone="error"
                {...(errorState.staleRevision
                  ? { action: { label: t("common.action.reload"), onPress: remote.reload } }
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

function useSyncAccountPreferences() {
  const api = useApi();
  const { setLocale } = useI18n();
  const appTheme = useAppTheme();
  const prefsRemote = useRemote(
    useCallback((client: OnlineClient) => client.me.getPreferences({}), []),
  );

  const syncAccountPreferences = Effect.fn("branding-section.syncAccountPreferences")(
    function* (patch: {
      readonly locale?: Locale;
      readonly mode?: ThemeMode;
      readonly style?: ThemeStyle;
      readonly contrast?: ThemeContrast;
      readonly dynamicColor?: boolean;
    }) {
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
      if (patch.locale !== undefined) {
        setLocale(patch.locale);
      }
      if (prefsRemote.state._tag !== "Ready") return;
      const current = prefsRemote.state.value;
      const result = yield* Effect.promise(() =>
        saveAccountPreferences(api, current.revision, {
          locale: patch.locale,
          theme: {
            ...current.theme,
            mode: nextPref.mode,
            style: nextPref.style,
            contrast: nextPref.contrast,
            dynamicColor: nextPref.dynamicColor,
          },
        }),
      );
      if (result._tag === "Ok") {
        prefsRemote.set(result.value);
      }
    },
  );

  return syncAccountPreferences;
}

function PersonalAppearanceSection() {
  const { t, text, locale, local } = useI18n();
  const appTheme = useAppTheme();
  const syncAccountPreferences = useSyncAccountPreferences();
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
          onChange={(style) => forkFeatureEffect(syncAccountPreferences({ style }))}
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
          onChange={(mode) => forkFeatureEffect(syncAccountPreferences({ mode }))}
        />

        <SegmentedChoice<ThemeContrast>
          label={t("account.appearance.contrast")}
          value={appTheme.preference.contrast}
          choices={Arr.map(THEME_CONTRASTS, (c) => ({
            value: c,
            label: text(contrastNameText(c)),
          }))}
          onChange={(contrast) => forkFeatureEffect(syncAccountPreferences({ contrast }))}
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
          onChange={(dynamicColor) => forkFeatureEffect(syncAccountPreferences({ dynamicColor }))}
        />

        <LocaleSelect
          label={t("account.profile.language")}
          value={locale}
          testID="branding-language"
          onChange={(nextLocale) =>
            forkFeatureEffect(syncAccountPreferences({ locale: nextLocale }))
          }
        />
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
  remote: RemoteHandle<BrandingView>,
  setErrorState: (error: FormErrorState) => void,
) {
  const api = useApi();
  const i18n = useI18n();
  const { t } = i18n;
  const overlay = useOverlay();
  const [pdfTemplate, setPdfTemplate] = useState<PdfTemplate>("classic");
  const [accentColor, setAccentColor] = useState("#1F5FAF");
  const [footerText, setFooterText] = useState("");
  const [themeSource, setThemeSource] = useState<ThemeSource | null>(null);
  const [customSeed, setCustomSeed] = useState("");
  const [revision, setRevision] = useState<number>(1);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (remote.state._tag !== "Ready") return;
    const b = remote.state.value;
    setPdfTemplate(b.pdfTemplate);
    setAccentColor(b.accentColor);
    setFooterText(b.footerText ?? "");
    setThemeSource(b.theme);
    setCustomSeed(b.theme?._tag === "Seed" ? b.theme.seed : "");
    setRevision(b.revision);
    setErrorState(noFormError);
  }, [remote.state, setErrorState]);

  const handleSaveBranding = Effect.fn("branding-section.handleSaveBranding")(function* () {
    if (!editable) return;
    setSaving(true);
    setErrorState(noFormError);
    const payload = {
      pdfTemplate,
      accentColor: parseHex(Str.trim(accentColor)),
      footerText: Str.trim(footerText) || null,
      theme: themeSource,
    };
    const result = yield* updateBranding(api, workspaceId, revision, payload);
    setSaving(false);
    if (result._tag === "Ok") {
      remote.set(result.value);
      setRevision(result.value.revision);
      overlay.toast(t("common.toast.saved"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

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
    saving,
    handleSaveBranding,
  };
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
  const { t, local } = i18n;
  const overlay = useOverlay();
  const [uploadingImage, setUploadingImage] = useState<BrandingImage | null>(null);
  const handleUploadImage = Effect.fn("branding-section.handleUploadImage")(function* (
    kind: BrandingImage,
  ) {
    if (!editable) return;
    const picked = yield* pickBrandingImage();
    if (picked._tag === "Cancelled") return;
    if (picked._tag === "Invalid") {
      overlay.toast(
        picked.reason === "size"
          ? local(brandingImageCopy.tooLarge)
          : picked.reason === "type"
            ? t("settings.branding.uploadHint")
            : local(brandingImageCopy.pickerUnavailable),
      );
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
    if (result._tag === "Ok") {
      reload();
      overlay.toast(t("common.toast.saved"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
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
    if (result._tag === "Ok") {
      reload();
      overlay.toast(t("common.toast.deleted"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  return { uploadingImage, handleUploadImage, handleRemoveImage };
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
    saving,
    handleSaveBranding,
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
        <Button
          testID="branding-save"
          kind="filled"
          label={t("common.action.saveChanges")}
          busy={saving}
          disabled={invalidAccent}
          onPress={() => forkFeatureEffect(handleSaveBranding())}
        />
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
