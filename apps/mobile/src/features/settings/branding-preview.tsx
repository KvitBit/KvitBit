import type { BrandingView } from "@kvitbit/api-contract";
import type { BrandingImage, Locale, PdfTemplate, WorkspaceId } from "@kvitbit/domain/contract";
import { describeError, UiError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Stream from "effect/Stream";
import { useCallback, useEffect, useRef, useState } from "react";
import { Image, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { PdfPage } from "../../platform/pdf-page";
import { streamFetch } from "../../platform/stream-fetch";
import { type Transfer, useTransfer } from "../../platform/transfer";
import { type ApiRunner, useApi } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { Banner, Section } from "../../ui";
import { forkFeatureEffect, runFeatureCallback } from "../shared/ui-effect";

type ImagePreview =
  | { readonly _tag: "Empty" }
  | { readonly _tag: "Ready"; readonly uri: string }
  | { readonly _tag: "Failed"; readonly error: UiError };

const brandingPath = (workspaceId: WorkspaceId, leaf: string) =>
  `/workspaces/${workspaceId}/branding/${leaf}`;

const readImage = (transfer: Transfer, path: string, filename: string) =>
  fromMobilePromise(() => transfer.download({ path, filename })).pipe(
    Effect.map(
      (result): ImagePreview =>
        result._tag === "Ok"
          ? { _tag: "Ready", uri: result.value.ref }
          : { _tag: "Failed", error: result.error },
    ),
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

/** The thumbnail slot of a branding image row: image, empty hint or retryable error. */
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

interface PreviewProps {
  readonly workspaceId: WorkspaceId;
  readonly pdfTemplate: PdfTemplate;
  readonly accentColor: string | null;
  readonly footerText: string | null;
  readonly images: string;
}

const requestPreview = (
  api: ApiRunner,
  workspaceId: WorkspaceId,
  locale: Locale,
  branding: {
    readonly pdfTemplate: PdfTemplate;
    readonly accentColor: string;
    readonly footerText: string | null;
  },
) =>
  fromMobilePromise(() =>
    api.run((client) =>
      client.branding
        .previewPdf({
          params: { workspaceId },
          payload: {
            branding,
            kind: "invoice",
            language: locale,
          },
        })
        .pipe(
          Effect.flatMap(Stream.mkUint8Array),
          Effect.map(Base64.encode),
          Effect.provideServiceEffect(FetchHttpClient.Fetch, streamFetch),
        ),
    ),
  );

export function BrandingPdfPreview({
  workspaceId,
  pdfTemplate,
  accentColor,
  footerText,
  images,
}: PreviewProps) {
  const { t, text, locale } = useI18n();
  const api = useApi();
  const [pdf, setPdf] = useState<string | null>(null);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState<UiError | null>(null);
  const previousFooter = useRef(footerText);
  // Only text needs a pause. The endpoint merges the saved images into the draft.
  // biome-ignore lint/correctness/useExhaustiveDependencies: image changes and retries invalidate the rendered sample.
  useEffect(() => {
    if (accentColor === null) return;
    const delay = previousFooter.current === footerText ? 0 : 350;
    previousFooter.current = footerText;
    return runFeatureCallback({
      effect: requestPreview(api, workspaceId, locale, {
        pdfTemplate,
        accentColor,
        footerText,
      }).pipe(
        Effect.delay(delay),
        Effect.orElseSucceed(() => ({ _tag: "Err" as const, error: UiError.unexpected() })),
        Effect.tap((result) =>
          Effect.sync(() => {
            if (result._tag === "Err") setError(result.error);
            else {
              setPdf(result.value);
              setError(null);
            }
          }),
        ),
      ),
      onExit: () => undefined,
    });
  }, [api, workspaceId, pdfTemplate, accentColor, footerText, images, locale, attempt]);

  return (
    <Section title={t("settings.branding.pdfPreview")}>
      {pdf !== null && (
        <PdfPage
          pdf={pdf}
          downloadLabel={t("documents.detail.actions.downloadPdf")}
          accessibilityLabel={t("settings.branding.pdfPreview")}
          onRenderError={() => setError(UiError.unexpected())}
        />
      )}
      {error !== null && (
        <Banner
          text={text(describeError(error).text)}
          action={{ label: t("common.action.retry"), onPress: () => retry((n) => n + 1) }}
        />
      )}
    </Section>
  );
}
