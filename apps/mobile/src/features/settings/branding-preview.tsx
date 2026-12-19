import type { BrandingView } from "@kvitbit/api-contract";
import type { BrandingImage, Locale, WorkspaceId } from "@kvitbit/domain/contract";
import { describeError, UiError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import FileText from "lucide-react-native/icons/file-text";
import { useCallback, useEffect, useState } from "react";
import { Image, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { savedFileDisplayUri, type Transfer, useTransfer } from "../../platform/transfer";
import { fromMobilePromise } from "../../runtime/request-intent";
import { Banner, Button, Card, LocaleSelect, Section, Skeleton, Text } from "../../ui";
import { forkFeatureEffect } from "../shared/ui-effect";

type ImagePreview =
  | { readonly _tag: "Empty" }
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Ready"; readonly uri: string }
  | { readonly _tag: "Failed"; readonly error: UiError };

const brandingPath = (workspaceId: WorkspaceId, leaf: string) =>
  `/workspaces/${workspaceId}/branding/${leaf}`;

const readImage = (transfer: Transfer, path: string, filename: string) =>
  fromMobilePromise(() => transfer.download({ path, filename })).pipe(
    Effect.map((result): ImagePreview => {
      if (result._tag === "Err") return { _tag: "Failed", error: result.error };
      const uri = savedFileDisplayUri(result.value.ref);
      return uri === null
        ? { _tag: "Failed", error: UiError.unexpected() }
        : { _tag: "Ready", uri };
    }),
    Effect.orElseSucceed((): ImagePreview => ({ _tag: "Failed", error: UiError.unexpected() })),
  );

/**
 * Fetches a saved logo or stamp through `branding.getImage`. The image's sha256 and updatedAt key
 * the request, so a saved upload or removal refreshes the thumbnail.
 */
function useBrandingImagePreview(
  workspaceId: WorkspaceId,
  kind: BrandingImage,
  image: BrandingView[BrandingImage],
) {
  const transfer = useTransfer();
  const [state, setState] = useState<ImagePreview>({ _tag: "Empty" });
  const [attempt, setAttempt] = useState(0);
  const version = image === null ? null : `${image.sha256}:${image.updatedAt}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs the fetch on retry.
  useEffect(() => {
    if (version === null) {
      setState({ _tag: "Empty" });
      return;
    }
    let active = true;
    setState({ _tag: "Loading" });
    forkFeatureEffect(
      readImage(transfer, brandingPath(workspaceId, kind), `${kind}-${version}`).pipe(
        Effect.andThen((next) => Effect.sync(() => active && setState(next))),
      ),
    );
    return () => {
      active = false;
    };
  }, [transfer, workspaceId, kind, version, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, retry };
}

/** The thumbnail slot of a branding image row: skeleton, image, empty hint or retryable error. */
export function BrandingImageThumb(props: {
  readonly workspaceId: WorkspaceId;
  readonly kind: BrandingImage;
  readonly image: BrandingView[BrandingImage];
}) {
  const { t, text } = useI18n();
  const { state, retry } = useBrandingImagePreview(props.workspaceId, props.kind, props.image);
  switch (state._tag) {
    case "Empty":
      return null;
    case "Loading":
      return (
        <View testID={`branding-${props.kind}-loading`}>
          <Skeleton className="size-16" />
        </View>
      );
    case "Ready":
      return (
        <Image
          testID={`branding-${props.kind}-image`}
          accessibilityLabel={t(`settings.branding.${props.kind}`)}
          source={{ uri: state.uri }}
          resizeMode="contain"
          className="size-16"
        />
      );
    case "Failed":
      return (
        <View testID={`branding-${props.kind}-failed`} className="w-full">
          <Banner
            text={text(describeError(state.error).text)}
            action={{ label: t("common.action.retry"), onPress: retry }}
          />
        </View>
      );
  }
}

const openPreview = Effect.fn("branding-preview.open")(function* (
  transfer: Transfer,
  workspaceId: WorkspaceId,
  branding: BrandingView,
  language: Locale,
) {
  const downloaded = yield* fromMobilePromise(() =>
    transfer.download({
      path: brandingPath(workspaceId, "preview-pdf"),
      json: {
        branding: {
          pdfTemplate: branding.pdfTemplate,
          accentColor: branding.accentColor,
          footerText: branding.footerText,
        },
        kind: "invoice",
        language,
      },
      filename: `branding-preview-${branding.revision}-${language}.pdf`,
      contentType: "application/pdf",
    }),
  );
  if (downloaded._tag === "Err") return downloaded;
  return yield* fromMobilePromise(() => transfer.open(downloaded.value));
});

/**
 * Opens `branding.previewPdf` for the saved branding in the system document viewer, as the
 * document detail does. The preview follows the last saved revision, not unsaved edits.
 */
export function BrandingPdfPreview(props: {
  readonly workspaceId: WorkspaceId;
  readonly branding: BrandingView;
}) {
  const { t, text, locale } = useI18n();
  const transfer = useTransfer();
  const [language, setLanguage] = useState<Locale>(locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const run = () => {
    setBusy(true);
    setError(null);
    forkFeatureEffect(
      openPreview(transfer, props.workspaceId, props.branding, language).pipe(
        Effect.map((result) => (result._tag === "Ok" ? null : result.error)),
        Effect.orElseSucceed(() => null),
        Effect.andThen((next) =>
          Effect.sync(() => {
            setBusy(false);
            setError(next);
          }),
        ),
      ),
    );
  };
  return (
    <Section title={t("settings.branding.pdfPreview")}>
      <Card>
        <LocaleSelect
          label={t("account.profile.language")}
          value={language}
          onChange={setLanguage}
          testID="branding-preview-language"
        />
        {error !== null && (
          <Banner
            text={text(describeError(error).text)}
            action={{ label: t("common.action.retry"), onPress: run }}
          />
        )}
        <Button
          testID="branding-preview-pdf"
          kind="tonal"
          icon={FileText}
          label={t("common.action.preview")}
          busy={busy}
          onPress={run}
        />
        <Text variant="meta" color="onSurfaceVariant">
          {t("settings.branding.defaultTemplate")}:{" "}
          {t(`enum.pdfTemplate.${props.branding.pdfTemplate}`)}
        </Text>
      </Card>
    </Section>
  );
}
