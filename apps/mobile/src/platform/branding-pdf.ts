import type { Locale, PdfTemplate, WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Stream from "effect/Stream";
import type { ApiRunner } from "../runtime/api-runtime";
import { fromMobilePromise } from "../runtime/request-intent";
import { streamFetch } from "./stream-fetch";

export const requestBrandingPdf = ({
  api,
  workspaceId,
  locale,
  branding,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly locale: Locale;
  readonly branding: {
    readonly pdfTemplate: PdfTemplate;
    readonly accentColor: string;
    readonly footerText: string | null;
  };
}) =>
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
