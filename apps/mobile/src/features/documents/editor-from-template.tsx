import {
  type DocumentInput,
  type TemplateId,
  TemplateInput,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { type ApiResult, err, isRetryable, ok, type UiError } from "@kvitbit/ui-port/api";
import { canWriteWorkspace } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { type ReactNode, useEffect, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi, useReloadSignal } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import {
  Banner,
  Button,
  DocumentEditorFooterSkeleton,
  DocumentEditorSkeleton,
  Screen,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { requestErrorText } from "../shared/request-mutation";

const decodeTemplatePrefill = Schema.decodeUnknownOption(Schema.toCodecJson(TemplateInput));

const cachedTemplatePrefill = Effect.fn("TemplatePreview.cachedFallback")(function* (
  api: ApiRunner,
  workspaceId: WorkspaceSummary["id"],
  templateId: TemplateId,
): Effect.fn.Return<Option.Option<DocumentInput>> {
  const templates = yield* fromMobilePromise(() =>
    api.store((store) => store.lookup({ kind: "templates", workspaceId })),
  ).pipe(Effect.orElseSucceed(() => err({ _tag: "Offline" } as const)));
  if (templates._tag === "Err") return Option.none();
  const match = Arr.findFirst(templates.value, (row) => row["id"] === templateId);
  return Option.flatMap(match, (row) => decodeTemplatePrefill(row["input"]));
});

const previewTemplateDraft = Effect.fn("TemplatePreview.load")(function* (
  api: ApiRunner,
  workspace: WorkspaceSummary,
  templateId: TemplateId,
): Effect.fn.Return<ApiResult<DocumentInput>> {
  const preview = yield* fromMobilePromise(() =>
    api.run((client) =>
      client.templates.previewUse({
        params: { workspaceId: workspace.id, templateId },
        payload: {},
      }),
    ),
  ).pipe(Effect.orElseSucceed(() => err({ _tag: "Offline" } as const)));
  if (preview._tag === "Ok") return preview;
  if (!isRetryable(preview.error)) return preview;
  const fallback = yield* cachedTemplatePrefill(api, workspace.id, templateId);
  return Option.isSome(fallback) ? ok({ value: fallback.value }) : preview;
});

export function TemplateImportScreen({
  templateId,
  renderDraft,
}: {
  readonly templateId: TemplateId;
  readonly renderDraft: (input: DocumentInput) => ReactNode;
}) {
  const { workspace } = useWorkspace();
  const { t, text } = useI18n();
  const { writable, prefill, failure, retry } = useTemplatePreview(templateId);
  if (writable && prefill !== null) return renderDraft(prefill);
  let content: ReactNode = <DocumentEditorSkeleton label={t("common.state.loading")} />;
  if (!writable) {
    content = <Banner text={t(workspace.closed ? "shell.closedWorkspace" : "error.forbidden")} />;
  } else if (failure !== null) {
    content = (
      <>
        <Banner text={requestErrorText(failure, { t, text })} />
        <Button label={t("common.action.retry")} testID="template-import-retry" onPress={retry} />
      </>
    );
  }
  return (
    <Screen
      title={t("documents.editor.titleDraft")}
      back
      footer={writable && failure === null ? <DocumentEditorFooterSkeleton /> : undefined}
    >
      {content}
    </Screen>
  );
}

function useTemplatePreview(templateId: TemplateId) {
  const { workspace } = useWorkspace();
  const api = useApi();
  const writable = canWriteWorkspace(workspace);
  const [prefill, setPrefill] = useState<DocumentInput | null>(null);
  const [failure, setFailure] = useState<UiError | null>(null);
  const [forkPreview, reloadPreview] = useReloadSignal();
  const retry = () => {
    setFailure(null);
    reloadPreview();
  };

  useEffect(() => {
    if (prefill !== null || writable === false) return;
    return forkPreview(
      previewTemplateDraft(api, workspace, templateId).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            if (result._tag === "Err") setFailure(result.error);
            else setPrefill(result.value);
          }),
        ),
      ),
    );
  }, [api, forkPreview, prefill, templateId, workspace, writable]);

  return { writable, prefill, failure, retry };
}
