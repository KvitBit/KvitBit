import { ContactId, type WorkspaceSummary } from "@kvitbit/domain/contract";
import { Remote } from "@kvitbit/ui-port/api";
import { normalizeIco } from "@kvitbit/ui-port/format";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useLocalSearchParams } from "expo-router";
import Archive from "lucide-react-native/icons/archive";
import Pencil from "lucide-react-native/icons/pencil";
import { useEffect, useRef } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate, param } from "../../navigation/routes";
import { DetailCardSkeleton, EmptyState, IconButton, RemoteView, Screen } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { useEditReview } from "../shared/edit-model";
import { InlineReview } from "../shared/edit-review";
import { ErrorScreen } from "../shared/error-screen";
import { useConflictReload } from "../shared/use-conflict-reload";
import { useContactDetailData } from "./contact-detail-data";
import {
  useContactRequestGuards,
  useContactRequests,
  useRegistryLookup,
} from "./contact-detail-requests";
import { ContactDetailView as DetailView } from "./contact-detail-view";
import { useContactDraft } from "./contact-draft";
import { ContactEditorView as EditorView } from "./contact-editor-view";
import { contactEdits } from "./contact-review";
import { type ContactRecord, parseContactView } from "./model";
import { RefreshSourceContact } from "./refresh-source-contact";

export type ContactDetailViewProps = Parameters<typeof DetailView>[0];
export type ContactEditorViewProps = Parameters<typeof EditorView>[0];

export function ContactDetailView(props: ContactDetailViewProps) {
  return <DetailView {...props} />;
}

export function ContactEditorView(props: ContactEditorViewProps) {
  return <EditorView {...props} />;
}

export function ContactDetailScreen() {
  const { workspace } = useWorkspace();
  const params = useLocalSearchParams<{ id?: string; mode?: string }>();
  const rawId = param(params.id) ?? "new";
  const contactId =
    rawId === "new" ? null : Option.getOrNull(Schema.decodeOption(ContactId)(rawId));
  if (rawId !== "new" && contactId === null) return <ErrorScreen kind="not_found" />;
  const initialMode = param(params.mode) === "edit" || rawId === "new" ? "edit" : "view";
  return (
    <WorkspaceContactDetail
      key={`${workspace.id}/${rawId}/${initialMode}`}
      workspace={workspace}
      contactId={contactId}
      initialMode={initialMode}
    />
  );
}

function WorkspaceContactDetail({
  workspace,
  contactId,
  initialMode,
}: {
  readonly workspace: WorkspaceSummary;
  readonly contactId: ContactId | null;
  readonly initialMode: "view" | "edit";
}) {
  const { t } = useI18n();
  const guards = useContactRequestGuards();
  const lookup = useRegistryLookup(guards.lookupSequence);
  const data = useContactDetailData({ workspace, contactId });

  const draft = useContactDraft({
    initialMode,
    loadedRecord: data.record,
    savingRef: guards.savingRef,
    invalidateLookup: lookup.invalidateLookup,
    clearLookupNotice: () => lookup.setAresNotice(null),
  });
  const conflict = useEditReview({
    workspaceId: workspace.id,
    kind: "contacts.update",
    draft: draft.form,
    id: draft.mode === "edit" ? contactId : null,
  });
  const attempted = useRef<typeof draft.form | null>(null);
  if (attempted.current === null && draft.form.editingRevision !== null)
    attempted.current = draft.form;
  const context = {
    attempted,
    reviewing: conflict.active,
    workspace,
    contactId,
    savingRef: guards.savingRef,
    mounted: guards.mounted,
    editable: data.editable,
    contactRemote: data.contactRemote,
  };
  const requests = useContactRequests({ context, draft, lookup });
  const { markDirty } = requests.autosave;
  useEffect(() => {
    if (contactId !== null && draft.restoredRegistryDraft > 0) {
      markDirty("discrete");
    }
  }, [contactId, draft.restoredRegistryDraft, markDirty]);
  const reload = useContactReload({ workspace, contactId, guards, draft, data, requests });
  const editor = contactEditorProps(reload, draft, lookup, requests, contactId !== null);

  if (contactId === null) {
    return (
      <Screen title={t("contacts.list.new")} back>
        <NewContactEditor editable={data.editable} editor={editor} />
      </Screen>
    );
  }
  const { archiving, onArchive, ...registry } = requests.detail;
  return (
    <ExistingContactScreen
      data={data}
      archive={{ archiving, onArchive }}
      detail={{ workspace, ...registry }}
      draft={draft}
      editor={
        conflict.active
          ? {
              ...editor,
              autosave: conflict.review === null && !conflict.waiting ? editor.autosave : undefined,
              staleRevision: false,
              review: (
                <InlineReview
                  conflict={conflict}
                  edits={contactEdits({
                    form: draft.form,
                    baseline: attempted.current ?? draft.form,
                  })}
                  onResolved={reload}
                />
              ),
            }
          : editor
      }
    />
  );
}

function useContactReload({
  workspace,
  contactId,
  guards,
  draft,
  data,
  requests,
}: {
  readonly workspace: WorkspaceSummary;
  readonly contactId: ContactId | null;
  readonly guards: ReturnType<typeof useContactRequestGuards>;
  readonly draft: ContactDraft;
  readonly data: ContactData;
  readonly requests: ContactRequests;
}) {
  const validate = useConflictReload({ scope: workspace.id, draft: draft.form });
  const reload = () => {
    if (contactId === null || guards.savingRef.current) return;
    validate(
      (store) =>
        store
          .get({
            collection: "contacts",
            workspaceId: workspace.id,
            id: contactId,
            policy: "serverOnly",
          })
          .pipe(Effect.map((got) => parseContactView(got.value))),
      (record) => {
        if (record === null) return;
        data.contactRemote.set(record);
        draft.reloadLatest(record);
        requests.autosave.markReloaded();
      },
    );
  };
  return reload;
}

type ContactData = ReturnType<typeof useContactDetailData>;
type ContactDraft = ReturnType<typeof useContactDraft>;
type RegistryLookup = ReturnType<typeof useRegistryLookup>;
type ContactRequests = ReturnType<typeof useContactRequests>;
type EditorProps = Omit<ContactEditorViewProps, "isNew">;

function contactEditorProps(
  reload: () => void,
  draft: ContactDraft,
  lookup: RegistryLookup,
  requests: ContactRequests,
  isExisting: boolean,
): EditorProps {
  return {
    form: draft.form,
    onChangeForm: (updater, input) => {
      draft.handleChangeForm(updater);
      if (isExisting) requests.autosave.markDirty(input);
    },
    clientErrors: draft.clientErrors,
    serverIssues: draft.serverIssues,
    bannerError: draft.bannerError,
    staleRevision: draft.staleRevision,
    duplicateIco: draft.duplicateIco,
    onReloadLatest: reload,
    ...requests.editor,
    lookingUpAres: lookup.lookingUpAres,
    aresNotice: lookup.aresNotice?.ico === normalizeIco(draft.form.ico) ? lookup.aresNotice : null,
    autosave: isExisting
      ? {
          state: requests.autosave.state,
          onRetry: requests.autosave.retry,
          onReload: reload,
        }
      : undefined,
  };
}

function NewContactEditor({
  editable,
  editor,
}: {
  readonly editable: boolean;
  readonly editor: EditorProps;
}) {
  const { t } = useI18n();
  if (!editable) return <EmptyState title={t("error.forbidden")} />;
  return <ContactEditorView {...editor} isNew staleRevision={false} />;
}

interface ExistingContactProps {
  readonly data: ContactData;
  readonly archive: Pick<ContactRequests["detail"], "archiving" | "onArchive">;
  readonly detail: Pick<ContactDetailViewProps, "workspace"> &
    Omit<ContactRequests["detail"], "archiving" | "onArchive">;
  readonly draft: ContactDraft;
  readonly editor: EditorProps;
}

export function ContactDetailActions({
  archiving,
  onEdit,
  onArchive,
}: {
  readonly archiving: boolean;
  readonly onEdit: () => void;
  readonly onArchive: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <IconButton icon={Pencil} label={t("common.action.edit")} onPress={onEdit} />
      <IconButton
        icon={Archive}
        label={t("common.action.archive")}
        disabled={archiving}
        onPress={onArchive}
      />
    </>
  );
}

function ExistingContactScreen(props: ExistingContactProps) {
  const { t } = useI18n();
  const { contactRemote, documentsRemote, receivablesRemote, expensesRemote, record, editable } =
    props.data;
  const editing =
    props.draft.mode === "edit" && editable && props.draft.form.editingRevision !== null;
  return (
    <Screen
      title={record?.name ?? t("contacts.editor.title")}
      back
      actions={
        record !== null && editable && !editing ? (
          <ContactDetailActions
            archiving={props.archive.archiving}
            onEdit={() => props.draft.edit(record)}
            onArchive={props.archive.onArchive}
          />
        ) : null
      }
      onRefresh={() => {
        contactRemote.reload();
        documentsRemote.reload();
        receivablesRemote.reload();
        expensesRemote.reload();
      }}
      refreshing={Remote.isBusy(contactRemote.state)}
    >
      <RemoteView
        state={contactRemote.state}
        onRetry={contactRemote.reload}
        loading={<DetailCardSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {(contact) => <ExistingContactContent {...props} contact={contact} editing={editing} />}
      </RemoteView>
    </Screen>
  );
}

function ExistingContactContent({
  contact,
  editing,
  data,
  detail,
  editor,
}: ExistingContactProps & {
  readonly contact: ContactRecord | null;
  readonly editing: boolean;
}) {
  const { t } = useI18n();
  if (contact === null) return <EmptyState title={t("error.notFound")} />;
  if (editing) {
    return <ContactEditorView {...editor} isNew={false} />;
  }
  return (
    <>
      {contact.remote !== undefined && !contact.archived && (
        <RefreshSourceContact
          workspace={detail.workspace}
          contactId={contact.id}
          onRefreshed={data.contactRemote.reload}
        />
      )}
      <ContactDetailView
        {...detail}
        contact={contact}
        documents={data.documentsRemote.state}
        onRetryDocuments={data.documentsRemote.reload}
        receivables={data.receivablesRemote.state}
        onRetryReceivables={data.receivablesRemote.reload}
        expenses={data.expensesRemote.state}
        onRetryExpenses={data.expensesRemote.reload}
        onNavigate={(route) => navigate(route)}
      />
    </>
  );
}
