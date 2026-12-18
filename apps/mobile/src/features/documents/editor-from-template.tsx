import type { TemplateId, TemplateInput } from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import { canWriteWorkspace } from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import { type ReactNode, useEffect, useState } from "react";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useApi, useReloadSignal } from "../../runtime/api-runtime";
import {
  fromMobilePromise,
  isRequestIntentExpired,
  requestIntentFailure,
} from "../../runtime/request-intent";
import {
  Banner,
  Button,
  DocumentEditorFooterSkeleton,
  DocumentEditorSkeleton,
  type Overlay,
  Screen,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { requestErrorText, useRequestOwner } from "../shared/request-mutation";
import { runFeatureEffect } from "../shared/ui-effect";
import { discardExpiredTemplateImport, importTemplate } from "./template-import";

export function TemplateImportScreen({
  templateId,
  renderDraft,
}: {
  readonly templateId: TemplateId;
  readonly renderDraft: (input: TemplateInput) => ReactNode;
}) {
  const { workspace } = useWorkspace();
  const i18n = useI18n();
  const { t, text } = i18n;
  const { writable, prefill, failure, restarting, startNewImport, retry } =
    useTemplateImport(templateId);
  const expired = failure !== null && isRequestIntentExpired(failure);
  if (writable && prefill !== null) return renderDraft(prefill);
  return (
    <Screen
      title={t("documents.editor.titleDraft")}
      back
      footer={writable && failure === null ? <DocumentEditorFooterSkeleton /> : undefined}
    >
      {!writable ? (
        <Banner text={t(workspace.closed ? "shell.closedWorkspace" : "error.forbidden")} />
      ) : failure === null ? (
        <DocumentEditorSkeleton label={t("common.state.loading")} />
      ) : (
        <>
          <Banner text={requestErrorText(failure, { t, text })} />
          {expired ? (
            <>
              <Button
                kind="outlined"
                label={t("mobile.documents.reviewDocuments")}
                testID="template-import-review-documents"
                disabled={restarting}
                onPress={() =>
                  navigate({ _tag: "Documents", ws: workspace.slug, query: {} }, { replace: true })
                }
              />
              <Button
                label={t("mobile.documents.startNewImport")}
                testID="template-import-start-new"
                busy={restarting}
                onPress={() => startNewImport()}
              />
            </>
          ) : (
            <Button
              label={t("common.action.retry")}
              testID="template-import-retry"
              onPress={retry}
            />
          )}
        </>
      )}
    </Screen>
  );
}

function useTemplateImport(templateId: TemplateId) {
  const { workspace } = useWorkspace();
  const i18n = useI18n();
  const api = useApi();
  const overlay = useOverlay();
  const requestOwner = useRequestOwner(workspace.id);
  const writable = canWriteWorkspace(workspace);
  const [prefill, setPrefill] = useState<TemplateInput | null>(null);
  const [failure, setFailure] = useState<UiError | null>(null);
  const [importSignal, reloadImport] = useReloadSignal();
  const retry = () => {
    setFailure(null);
    reloadImport();
  };
  const { restarting, startNewImport } = useTemplateImportRestart({
    requestOwner,
    templateId,
    i18n,
    overlay,
    retry,
    setFailure,
  });

  useEffect(() => {
    if (prefill !== null || !writable || requestOwner === null || importSignal.aborted) return;
    let active = true;
    runFeatureEffect(importTemplate(requestOwner, workspace, templateId, api)).then((result) => {
      if (!active || importSignal.aborted) return;
      if (result._tag === "Err") {
        setFailure(result.error);
      } else if ("prefill" in result.value) {
        setPrefill(result.value.prefill);
      } else {
        navigate(
          { _tag: "DocumentEdit", ws: workspace.slug, id: result.value.id },
          { replace: true },
        );
      }
    });
    return () => {
      active = false;
    };
  }, [api, importSignal, prefill, requestOwner, templateId, workspace, writable]);

  return { writable, prefill, failure, restarting, startNewImport, retry };
}

function useTemplateImportRestart({
  requestOwner,
  templateId,
  i18n: { t },
  overlay,
  retry,
  setFailure,
}: {
  readonly requestOwner: string | null;
  readonly templateId: TemplateId;
  readonly i18n: I18n;
  readonly overlay: Overlay;
  readonly retry: () => void;
  readonly setFailure: (failure: UiError) => void;
}) {
  const [restarting, setRestarting] = useState(false);
  const startNewImport = Effect.fn("startNewImport")(function* () {
    if (requestOwner === null || restarting === true) return;
    setRestarting(true);
    const label = t("mobile.documents.startNewImport");
    yield* Effect.gen(function* () {
      const confirmed = yield* fromMobilePromise(() =>
        overlay.confirm({
          title: label,
          body: t("mobile.documents.checkWhetherTheEarlierImport"),
          confirmLabel: label,
          cancelLabel: t("common.action.cancel"),
        }),
      );
      if (!confirmed) return;
      yield* discardExpiredTemplateImport(requestOwner, templateId);
      retry();
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() =>
          setFailure(
            error._tag === "SchemaError" ? UiError.offline : requestIntentFailure(error.cause),
          ),
        ),
      ),
      Effect.ensuring(Effect.sync(() => setRestarting(false))),
    );
  }, runFeatureEffect);

  return { restarting, startNewImport };
}
