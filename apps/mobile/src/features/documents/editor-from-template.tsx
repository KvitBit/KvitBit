import type { TemplateId, TemplateInput } from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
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
import { canWriteWorkspace } from "../dashboard/model";
import { runFeatureEffect } from "../ui-effect";
import { requestErrorText, useRequestOwner } from "./request-mutation";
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
  const { t, local, text } = i18n;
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
          <Banner text={requestErrorText(failure, { local, text })} />
          {expired ? (
            <>
              <Button
                kind="outlined"
                label={local({
                  cs: "Zkontrolovat doklady",
                  en: "Review documents",
                  pl: "Sprawdź dokumenty",
                  sk: "Skontrolovať doklady",
                  uk: "Перевірити документи",
                  vi: "Kiểm tra chứng từ",
                })}
                testID="template-import-review-documents"
                disabled={restarting}
                onPress={() =>
                  navigate({ _tag: "Documents", ws: workspace.slug, query: {} }, { replace: true })
                }
              />
              <Button
                label={local({
                  cs: "Zahájit nový import",
                  en: "Start new import",
                  pl: "Rozpocznij nowy import",
                  sk: "Spustiť nový import",
                  uk: "Почати новий імпорт",
                  vi: "Bắt đầu lần nhập mới",
                })}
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
  i18n: { local, t },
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
    const label = local({
      cs: "Zahájit nový import",
      en: "Start new import",
      pl: "Rozpocznij nowy import",
      sk: "Spustiť nový import",
      uk: "Почати новий імпорт",
      vi: "Bắt đầu lần nhập mới",
    });
    yield* Effect.gen(function* () {
      const confirmed = yield* fromMobilePromise(() =>
        overlay.confirm({
          title: label,
          body: local({
            cs: "Zkontrolujte, zda už předchozí import nevytvořil koncept. Pokračováním vytvoříte nový koncept.",
            en: "Check whether the earlier import already created a draft. Continuing will start a new draft.",
            pl: "Sprawdź, czy poprzedni import nie utworzył już wersji roboczej. Jeśli przejdziesz dalej, powstanie nowa wersja robocza.",
            sk: "Skontrolujte, či predchádzajúci import už nevytvoril koncept. Pokračovaním vytvoríte nový koncept.",
            uk: "Перевірте, чи попередній імпорт уже не створив чернетку. Якщо продовжите, буде створено нову чернетку.",
            vi: "Hãy kiểm tra xem lần nhập trước đã tạo bản nháp chưa. Nếu tiếp tục, một bản nháp mới sẽ được tạo.",
          }),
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
