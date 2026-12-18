import type { DocumentId, TemplateId, WorkspaceId } from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { router } from "expo-router";
import Save from "lucide-react-native/icons/save";
import Send from "lucide-react-native/icons/send";
import { type ReactNode, useEffect, useRef } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useApi } from "../../runtime/api-runtime";
import {
  Banner,
  Button,
  DocumentEditorFooterSkeleton,
  DocumentEditorSkeleton,
  RemoteView,
  Screen,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { AutosaveStatus } from "../shared/autosave-status";
import { useEditReview } from "../shared/edit-model";
import { InlineReview } from "../shared/edit-review";
import { ReviewField, ReviewFields } from "../shared/review-fields";
import { useAutosave } from "../shared/use-autosave";
import { useConflictReload } from "../shared/use-conflict-reload";
import { draftEdits, reviewTotals } from "./draft-review";
import { useEditorCalculation, useEditorFx, useEditorServerPreview } from "./editor-calculation";
import { TemplateImportScreen } from "./editor-from-template";
import { EditorLinesSection } from "./editor-lines";
import type { EditorDraft } from "./editor-model";
import {
  EditorDatesSection,
  EditorNotesSection,
  EditorPartiesSection,
} from "./editor-parties-and-dates";
import { EditorPaymentSection } from "./editor-payment";
import { EditorContactPicker, EditorPricePicker } from "./editor-pickers";
import { EditorPreview } from "./editor-preview";
import { findEditorContact, useEditorReferences } from "./editor-references";
import {
  type DocumentEditorProps,
  useEditorControls,
  useEditorDraft,
  useEditorLineActions,
  useInitializeEditor,
} from "./editor-state";
import { editorWrites } from "./editor-write";
import { useRequestMutation, useRequestOwner } from "./request-mutation";

export { CreditNoteCreatorScreen } from "./editor-credit-note";
export function DocumentFromTemplateScreen({ templateId }: { readonly templateId: TemplateId }) {
  return (
    <TemplateImportScreen
      templateId={templateId}
      renderDraft={(input) => (
        <DocumentEditorScreen
          mode="new"
          kind={input.kind}
          contactId={input.contact}
          prefill={input}
        />
      )}
    />
  );
}
export type { DocumentEditorProps } from "./editor-state";

const validatedDocument =
  (workspaceId: WorkspaceId, id: DocumentId) => (store: LocalStoreService) =>
    store
      .get({ collection: "documents", workspaceId, id, policy: "serverOnly" })
      .pipe(Effect.map((got) => got.value));

function useDocumentEditor(props: DocumentEditorProps) {
  const { workspace } = useWorkspace();
  const i18n = useI18n();
  const api = useApi();
  const runMutation = useRequestMutation(workspace.id);
  const requestOwner = useRequestOwner(workspace.id);
  const overlay = useOverlay();
  const controls = useEditorControls();
  const references = useEditorReferences({
    issueBase: controls.issueBase,
    props,
    workspaceId: workspace.id,
    taxRegime: workspace.taxRegime,
  });
  const form = useEditorDraft({ props, references, requestOwner });
  const canSubmit = useInitializeEditor({
    props,
    references,
    draft: form.draft,
    setDraft: form.setRawDraft,
    touchedFields: form.touchedFields,
    controls,
  });
  useEditorFx({ draft: form.draft, run: api.run, workspaceId: workspace.id, controls });
  const calculation = useEditorCalculation({
    draft: form.draft,
    workspaceDefaults: references.workspaceDefaults,
    cnbFx: controls.cnbFx,
    local: i18n.local,
  });
  const serverPreview = useEditorServerPreview({
    draft: form.draft,
    validation: calculation.validation,
    workspaceId: workspace.id,
    showVat: references.workspaceDefaults.taxRegime === "vat_payer",
  });
  const lines = useEditorLineActions({
    setDraft: form.setDraft,
    taxRegime: references.workspaceDefaults.taxRegime,
  });
  const writes = editorWrites({
    context: {
      mode: props.mode,
      pendingDraftBaseline: form.pendingDraftBaseline,
      workspace,
      i18n,
      overlay,
      run: api.run,
      store: api.store,
      runMutation,
      requestOwner,
      references,
      controls,
    },
    draft: form.draft,
    validation: calculation.validation,
    canSubmit,
  });

  const conflict = useEditReview({
    workspaceId: workspace.id,
    kind: "documents.editDraft",
    draft: form.draft,
    id: props.mode === "edit" ? props.documentId : (controls.savedDoc.current?.id ?? null),
  });
  const attempted = useRef<EditorDraft | null>(null);
  if (attempted.current === null && form.draft !== null) attempted.current = form.draft;
  const isIssued = references.originalDoc?.status === "issued";
  const isLocked = references.originalDoc?.locked === true;
  const autosave = useDocumentAutosave({
    draft: form.draft,
    userEditVersion: form.userEditVersion,
    validation: calculation.validation,
    writes: {
      autosaveWrite: (draft, current) => {
        if (conflict.active) return Effect.succeed({ _tag: "Stale" });
        attempted.current = draft;
        return writes.autosaveWrite(draft, current);
      },
    },
    canSubmit: canSubmit && !conflict.active,
    isIssued,
    isLocked,
  });

  const handleReload = useDocumentReload({
    props,
    workspace,
    controls,
    references,
    form,
    autosave,
  });

  return {
    references,
    form,
    controls,
    calculation,
    serverPreview,
    lines,
    writes,
    autosave,
    handleReload,
    conflict,
    attempted,
    i18n,
    canSubmit,
    workspace,
    t: i18n.t,
  };
}

function useDocumentReload({
  props,
  workspace,
  controls,
  references,
  form,
  autosave,
}: {
  readonly props: DocumentEditorProps;
  readonly workspace: ReturnType<typeof useWorkspace>["workspace"];
  readonly controls: ReturnType<typeof useEditorControls>;
  readonly references: ReturnType<typeof useEditorReferences>;
  readonly form: ReturnType<typeof useEditorDraft>;
  readonly autosave: ReturnType<typeof useDocumentAutosave>;
}) {
  const id = props.mode === "edit" ? props.documentId : controls.savedDoc.current?.id;
  const validate = useConflictReload({
    scope: `${workspace.id}/${id ?? "new"}`,
    draft: form.draft,
  });
  return () => {
    if (id === undefined) return;
    validate(validatedDocument(workspace.id, id), (document) => {
      if (document.id !== id) return;
      if (props.mode === "new") {
        references.stageValidatedEdit(document);
        navigate({ _tag: "DocumentEdit", ws: workspace.slug, id }, { replace: true });
        return;
      }
      references.sourceDocRemote.set(document);
      controls.savedDraft.current = null;
      controls.savedDoc.current = document;
      controls.setIssueBase(null);
      controls.setBannerError(null);
      controls.setServerIssues([]);
      form.setRawDraft(null);
      autosave.markReloaded();
    });
  };
}

function useDocumentAutosave({
  draft,
  userEditVersion,
  validation,
  writes,
  canSubmit,
  isIssued,
  isLocked,
}: {
  readonly draft: ReturnType<typeof useEditorDraft>["draft"];
  readonly userEditVersion: number;
  readonly validation: { readonly hasErrors: boolean } | null;
  readonly writes: Pick<ReturnType<typeof editorWrites>, "autosaveWrite">;
  readonly canSubmit: boolean;
  readonly isIssued: boolean;
  readonly isLocked: boolean;
}) {
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const validationRef = useRef(validation);
  validationRef.current = validation;
  const canSubmitRef = useRef(canSubmit);
  canSubmitRef.current = canSubmit;
  const writesRef = useRef(writes);
  writesRef.current = writes;

  const autosave = useAutosave({
    adapter: {
      write: (currentDraft, isCurrent) => writesRef.current.autosaveWrite(currentDraft, isCurrent),
    },
    getPayload: () => draftRef.current,
    validate: () => ({
      valid:
        canSubmitRef.current &&
        draftRef.current !== null &&
        validationRef.current?.hasErrors === false,
    }),
  });

  const lastMarkedVersion = useRef(userEditVersion);
  useEffect(() => {
    if (!canSubmit || isIssued || isLocked || draft === null) return;
    if (userEditVersion === lastMarkedVersion.current) return;
    lastMarkedVersion.current = userEditVersion;
    autosave.markDirty("text");
  }, [canSubmit, draft, isIssued, isLocked, userEditVersion, autosave]);

  return autosave;
}

type DocumentEditor = ReturnType<typeof useDocumentEditor>;

function editorTitle(
  props: DocumentEditorProps,
  originalDoc: DocumentEditor["references"]["originalDoc"],
  t: ReturnType<typeof useI18n>["t"],
) {
  if (props.mode === "new") {
    return props.kind === "proforma"
      ? t("documents.editor.titleNewProforma")
      : t("documents.editor.titleNewInvoice");
  }
  return originalDoc?.status === "issued"
    ? t("documents.editor.titleIssued", { number: originalDoc.number ?? "" })
    : t("documents.editor.titleDraft");
}

export function DocumentEditorScreen(props: DocumentEditorProps) {
  const editor = useDocumentEditor(props);
  const { originalDoc } = editor.references;
  const isLocked = originalDoc?.locked === true;
  const isIssued = originalDoc?.status === "issued";
  const hasSavedTerms =
    props.mode === "new" || (editor.references.cachedTemplate?.seed ?? null) !== null;
  const isLoading =
    editor.form.draft === null &&
    editor.form.templateLoadFailure === null &&
    editor.form.pendingDraftMissing === false &&
    editor.controls.pendingCheckpoint === null &&
    editor.references.sourceDocRemote.state._tag !== "Failed" &&
    !(
      editor.references.templateContactId !== null &&
      editor.references.templateContactRemote.state._tag === "Failed"
    );
  const showFooter =
    !editor.conflict.waiting &&
    editor.conflict.review === null &&
    editor.form.draft !== null &&
    !isLocked &&
    editor.controls.pendingCheckpoint === null;

  let footer: ReactNode;
  if (showFooter && editor.canSubmit) {
    footer = (
      <EditorFooter
        isIssued={isIssued}
        writes={editor.writes}
        autosave={editor.autosave}
        onReload={editor.handleReload}
      />
    );
  } else if (isLoading || showFooter) {
    footer = <DocumentEditorFooterSkeleton />;
  }

  return (
    <Screen
      title={editorTitle(props, originalDoc, editor.t)}
      back={() => {
        if (!(isIssued || isLocked)) editor.autosave.flush();
        if (router.canGoBack()) {
          router.back();
        } else {
          navigate({ _tag: "Documents", ws: editor.workspace.slug, query: {} }, { replace: true });
        }
      }}
      footer={footer}
    >
      <EditorContent
        editor={editor}
        isLocked={isLocked}
        isIssued={isIssued}
        hasSavedTerms={hasSavedTerms}
      />
    </Screen>
  );
}

function EditorFooter({
  isIssued,
  writes: { busyMode, submit },
  autosave,
  onReload,
}: {
  readonly isIssued: boolean;
  readonly writes: DocumentEditor["writes"];
  readonly autosave: DocumentEditor["autosave"];
  readonly onReload: () => void;
}) {
  const { t } = useI18n();
  if (isIssued) {
    return (
      <Button
        kind="outlined"
        icon={Save}
        label={t("common.action.saveChanges")}
        busy={busyMode === "save"}
        disabled={busyMode !== null}
        testID="editor-save-button"
        onPress={() => submit("save")}
      />
    );
  }
  return (
    <>
      <AutosaveStatus state={autosave.state} onRetry={autosave.retry} onReload={onReload} />
      <Button
        kind="filled"
        icon={Send}
        label={t("documents.editor.issue")}
        busy={busyMode === "issue"}
        disabled={busyMode !== null}
        testID="editor-issue-button"
        onPress={() => submit("issue")}
      />
    </>
  );
}

interface EditorContentProps {
  readonly editor: DocumentEditor;
  readonly isLocked: boolean;
  readonly isIssued: boolean;
  readonly hasSavedTerms: boolean;
}

function EditorContent({ editor, isLocked, isIssued, hasSavedTerms }: EditorContentProps) {
  const { t, local, text } = useI18n();
  const { sourceDocRemote, templateContactId, templateContactRemote } = editor.references;
  const { draft, templateLoadFailure, pendingDraftMissing } = editor.form;
  if (sourceDocRemote.state._tag === "Failed") {
    return (
      <RemoteView
        state={sourceDocRemote.state}
        onRetry={sourceDocRemote.reload}
        loading={<DocumentEditorSkeleton label={t("common.state.loading")} />}
      >
        {() => null}
      </RemoteView>
    );
  }
  if (templateContactId !== null && templateContactRemote.state._tag === "Failed") {
    return (
      <RemoteView
        state={templateContactRemote.state}
        onRetry={templateContactRemote.reload}
        loading={<DocumentEditorSkeleton label={t("common.state.loading")} />}
      >
        {() => null}
      </RemoteView>
    );
  }
  const lookupFailure = lookupFailureBanner(editor.references, { t, local, text });
  if (draft === null && lookupFailure !== null) return lookupFailure;
  if (draft === null && pendingDraftMissing) {
    return (
      <Banner
        tone="warning"
        text={local({
          cs: "Tento návrh už nečeká v zařízení. Otevřete seznam dokladů a ověřte, zda se synchronizoval.",
          en: "This draft is no longer waiting on this device. Open Documents to check whether it synced.",
          pl: "Ten szkic nie czeka już na tym urządzeniu. Otwórz listę dokumentów i sprawdź, czy został zsynchronizowany.",
          sk: "Tento návrh už nečaká v zariadení. Otvorte zoznam dokladov a overte, či sa synchronizoval.",
          uk: "Ця чернетка більше не очікує на пристрої. Перевірте список документів, чи вона синхронізувалася.",
          vi: "Bản nháp này không còn chờ trên thiết bị. Hãy mở Danh sách chứng từ để kiểm tra trạng thái đồng bộ.",
        })}
        action={{
          label: local({
            cs: "Doklady",
            en: "Documents",
            pl: "Dokumenty",
            sk: "Doklady",
            uk: "Документи",
            vi: "Chứng từ",
          }),
          onPress: () =>
            navigate(
              { _tag: "Documents", ws: editor.workspace.slug, query: {} },
              { replace: true },
            ),
        }}
      />
    );
  }
  if (editor.controls.pendingCheckpoint !== null)
    return <CheckpointRecovery writes={editor.writes} />;
  if (draft !== null) {
    return (
      <>
        {lookupFailure}
        <EditorForm
          editor={editor}
          draft={draft}
          isLocked={isLocked}
          isIssued={isIssued}
          hasSavedTerms={hasSavedTerms}
        />
      </>
    );
  }
  if (templateLoadFailure !== null) {
    return <TemplateLoadError editor={editor} failure={templateLoadFailure} />;
  }
  return <DocumentEditorSkeleton label={t("common.state.loading")} />;
}

function lookupFailureBanner(
  { wsRemote, contactsRemote, bankAccountsRemote, seriesRemote }: DocumentEditor["references"],
  { t, local, text }: Pick<ReturnType<typeof useI18n>, "t" | "local" | "text">,
) {
  const lookups = [wsRemote, contactsRemote, bankAccountsRemote, seriesRemote];
  const failedLookup = Arr.findFirst(lookups, (remote) => remote.state._tag === "Failed");
  if (Option.isSome(failedLookup) && failedLookup.value.state._tag === "Failed") {
    const error = describeError(failedLookup.value.state.error);
    return (
      <Banner
        text={`${local({
          cs: "Některá uložená nastavení faktury nejsou dostupná. Po obnovení připojení zkuste načtení znovu.",
          en: "Some saved invoice settings are unavailable. Reconnect and retry before continuing.",
          pl: "Niektóre zapisane ustawienia faktury są niedostępne. Po ponownym połączeniu spróbuj ponownie.",
          sk: "Niektoré uložené nastavenia faktúry nie sú dostupné. Po obnovení pripojenia skúste načítanie znova.",
          uk: "Деякі збережені налаштування рахунку недоступні. Відновіть з’єднання та повторіть спробу.",
          vi: "Một số cài đặt hóa đơn đã lưu hiện không khả dụng. Hãy kết nối lại rồi thử lại.",
        })} ${text(error.text)}`}
        tone="error"
        {...(error.retryable
          ? {
              action: {
                label: t("common.action.retry"),
                onPress: () => {
                  for (const remote of lookups) if (remote.state._tag === "Failed") remote.reload();
                },
              },
            }
          : {})}
      />
    );
  }
  return null;
}

function CheckpointRecovery({ writes }: { readonly writes: DocumentEditor["writes"] }) {
  const { t, local } = useI18n();
  return (
    <>
      <Banner
        text={local({
          cs: "Doklad se uložil, ale nastavení šablony se na tomto zařízení nepodařilo uložit. Než budete pokračovat, zkuste obnovu znovu.",
          en: "The document was saved, but its template settings could not be saved on this device. Retry recovery to continue.",
          pl: "Dokument został zapisany, ale nie udało się zapisać ustawień szablonu na tym urządzeniu. Aby kontynuować, ponów odzyskiwanie.",
          sk: "Doklad sa uložil, ale nastavenia šablóny sa na tomto zariadení nepodarilo uložiť. Skôr než budete pokračovať, skúste obnovu znova.",
          uk: "Документ збережено, але налаштування шаблону не вдалося зберегти на цьому пристрої. Щоб продовжити, повторіть відновлення.",
          vi: "Chứng từ đã được lưu, nhưng không thể lưu cài đặt mẫu trên thiết bị này. Hãy thử khôi phục lại để tiếp tục.",
        })}
      />
      <Button
        label={t("common.action.retry")}
        testID="editor-template-checkpoint-retry"
        busy={writes.busyMode !== null}
        onPress={() => writes.retryCheckpoint()}
      />
    </>
  );
}

function TemplateLoadError({
  editor,
  failure,
}: {
  readonly editor: DocumentEditor;
  readonly failure: "storage" | "revision";
}) {
  const { t, local } = useI18n();
  return (
    <Banner
      text={
        failure === "revision"
          ? local({
              cs: "Uložené nastavení šablony neodpovídá této verzi dokladu. Úpravy jsou pozastavené, aby se nezměnily údaje na dokladu.",
              en: "The saved template settings do not match this document revision. Editing is paused to protect the document’s terms.",
              pl: "Zapisane ustawienia szablonu nie pasują do tej wersji dokumentu. Edycja została wstrzymana, aby nie zmienić danych dokumentu.",
              sk: "Uložené nastavenia šablóny nezodpovedajú tejto verzii dokladu. Úpravy sú pozastavené, aby sa nezmenili údaje na doklade.",
              uk: "Збережені налаштування шаблону не відповідають цій версії документа. Редагування призупинено, щоб не змінити дані документа.",
              vi: "Cài đặt mẫu đã lưu không khớp với phiên bản này của chứng từ. Việc chỉnh sửa tạm dừng để không làm thay đổi thông tin trên chứng từ.",
            })
          : t("error.unknown")
      }
      action={{
        label: t("common.action.retry"),
        onPress: () => {
          editor.form.setTemplateLoadFailure(null);
          editor.references.sourceDocRemote.reload();
          editor.form.reloadTemplate();
        },
      }}
    />
  );
}

function EditorForm({
  editor,
  draft,
  isLocked,
  isIssued,
  hasSavedTerms,
}: EditorContentProps & { readonly draft: EditorDraft }) {
  const { workspace, references, controls, calculation, serverPreview, lines } = editor;
  const { setDraft } = editor.form;
  const showVat = references.workspaceDefaults.taxRegime === "vat_payer";
  const validation = controls.validationShown ? calculation.validation : null;
  const fields = { draft, setDraft, isLocked };
  return (
    <ReviewFields>
      <View className="gap-4">
        <InlineReview
          conflict={editor.conflict}
          edits={
            editor.conflict.review !== null && calculation.validation?.hasErrors === false
              ? draftEdits({ draft, baseline: editor.attempted.current ?? draft })
              : null
          }
          preview={(payload) => reviewTotals({ payload, draft, references, i18n: editor.i18n })}
          onResolved={editor.handleReload}
        />
        <EditorBanners
          editor={editor}
          isLocked={isLocked}
          isIssued={isIssued}
          hasSavedTerms={hasSavedTerms}
          draft={draft}
        />
        <ReviewField name="terms">
          <EditorPartiesSection
            {...fields}
            isIssued={isIssued}
            selectedContact={findEditorContact({
              contacts: references.contacts,
              id: draft.contactId,
            })}
            openPicker={() => controls.setContactPickerOpen(true)}
            validation={validation}
            serverIssues={controls.serverIssues}
          />
        </ReviewField>
        <ReviewField name="lines">
          <EditorLinesSection
            lines={draft.lines}
            preview={calculation.preview}
            validation={validation}
            addLine={lines.addLine}
            controls={{
              isLocked,
              showVat,
              pricesIncludeVat: draft.pricesIncludeVat,
              canPickPrice: !isLocked && references.priceList.length > 0,
              pickPrice: controls.setPricePickerLineKey,
              canRemoveLine: !isLocked && draft.lines.length > 1,
              removeLine: lines.removeLine,
              updateLine: lines.updateLine,
              currency: draft.currency,
            }}
          />
        </ReviewField>
        <EditorDatesSection {...fields} showTaxableSupplyDate={showVat} validation={validation} />
        <EditorPaymentSection
          {...fields}
          showVat={showVat}
          isIssued={isIssued}
          hasSavedTerms={hasSavedTerms}
          canAdmin={workspace.role === "owner" || workspace.role === "admin"}
          bankAccounts={references.bankAccounts}
          seriesList={references.seriesList}
          fxStatus={{
            fxLoading: controls.fxLoading,
            fxUnavailable: controls.fxUnavailable,
            cnbFx: controls.cnbFx,
            error: validation?.fx,
          }}
        />
        <EditorPreview
          preview={calculation.preview}
          serverPreview={serverPreview}
          currency={draft.currency}
          showVat={showVat}
          pricesIncludeVat={draft.pricesIncludeVat}
        />
        <ReviewField name="note">
          <EditorNotesSection {...fields} />
        </ReviewField>
        <EditorContactPicker references={references} setDraft={setDraft} controls={controls} />
        <EditorPricePicker
          draft={draft}
          references={references}
          setDraft={setDraft}
          controls={controls}
        />
      </View>
    </ReviewFields>
  );
}

function EditorBanners({
  editor,
  draft,
  isLocked,
  isIssued,
  hasSavedTerms,
}: EditorContentProps & { readonly draft: EditorDraft }) {
  const { t, local } = useI18n();
  const { bannerError, priceMismatchWarning } = editor.controls;
  return (
    <>
      {isLocked && <Banner tone="warning" text={t("documents.editor.locked")} />}
      {isIssued && !isLocked && (
        <Banner tone="warning" text={t("documents.editor.issuedWarning")} />
      )}
      {bannerError !== null && <Banner text={bannerError} />}
      {!hasSavedTerms && (
        <Banner
          text={local({
            cs: "Některá uložená nastavení se v editoru nezobrazují. Uložením se změní jen upravená pole.",
            en: "Some saved settings are unavailable in this editor. Saving changes only the fields you edit.",
            pl: "Niektóre zapisane ustawienia nie są dostępne w tym edytorze. Zapisanie zmieni tylko edytowane pola.",
            sk: "Niektoré uložené nastavenia sa v editore nezobrazujú. Uložením sa zmenia iba upravené polia.",
            uk: "Деякі збережені налаштування недоступні в цьому редакторі. Під час збереження зміняться лише поля, які ви редагуєте.",
            vi: "Một số cài đặt đã lưu không hiển thị trong trình chỉnh sửa này. Khi lưu, chỉ các trường bạn sửa mới thay đổi.",
          })}
        />
      )}
      {editor.references.templateContactArchived && draft.contactId === null && (
        <Banner
          tone="warning"
          text={local({
            cs: "Kontakt ze šablony je archivovaný. Vyberte jiný kontakt.",
            en: "The template's contact is archived. Select another contact.",
            pl: "Kontakt z szablonu jest zarchiwizowany. Wybierz inny kontakt.",
            sk: "Kontakt zo šablóny je archivovaný. Vyberte iný kontakt.",
            uk: "Контакт із шаблону архівовано. Виберіть інший контакт.",
            vi: "Liên hệ trong mẫu đã được lưu trữ. Hãy chọn liên hệ khác.",
          })}
        />
      )}
      {priceMismatchWarning !== null && <Banner tone="warning" text={priceMismatchWarning} />}
    </>
  );
}
