import type { ContactId, DocumentId, DocumentView, WorkspaceId } from "@kvitbit/domain/contract";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useMemo, useState } from "react";
import {
  type ApiRunner,
  type RemoteHandle,
  useApi,
  useScopedStoreRemote,
} from "../../runtime/api-runtime";
import {
  type BankAccountOption,
  type ContactOption,
  type PriceListOption,
  parseBankAccountOption,
  parseContactOption,
  parseContactSnapshot,
  parsePriceListOption,
  parseWorkspaceDefaults,
  type WorkspaceDefaultsView,
} from "./codecs";
import type { DocumentEditorProps } from "./editor-state";
import type { TemplateSeed } from "./template-import";

export function useEditorReferences({
  issueBase,
  props,
  workspaceId,
  taxRegime,
}: {
  readonly issueBase: DocumentView | null;
  readonly props: DocumentEditorProps;
  readonly workspaceId: WorkspaceId;
  readonly taxRegime: WorkspaceDefaultsView["taxRegime"];
}) {
  const workspace = useWorkspaceEditorQueries(workspaceId);
  const source = useEditorSource(props, workspaceId, issueBase);
  const options = useEditorOptions(workspace, taxRegime);
  const { wsRemote, contactsRemote, bankAccountsRemote, seriesRemote } = workspace;
  return {
    wsRemote,
    contactsRemote,
    bankAccountsRemote,
    seriesRemote,
    pendingOutboxRemote: workspace.pendingOutboxRemote,
    ...source,
    ...options,
  };
}

function useWorkspaceEditorQueries(workspaceId: WorkspaceId) {
  const wsRemote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) => store.lookup({ kind: "workspace", workspaceId }),
      [workspaceId],
    ),
    workspaceId,
    collections: [],
  });
  const contactsRemote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store
          .list({ collection: "contacts", workspaceId, query: { limit: 100 } })
          .pipe(Effect.map((listed) => listed.value)),
      [workspaceId],
    ),
    workspaceId,
    collections: ["contacts"],
  });
  const priceListRemote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store
          .list({ collection: "priceListItems", workspaceId, query: {} })
          .pipe(Effect.map((listed) => listed.value)),
      [workspaceId],
    ),
    workspaceId,
    collections: ["priceListItems"],
  });
  const bankAccountsRemote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) => store.lookup({ kind: "bankAccounts", workspaceId }),
      [workspaceId],
    ),
    workspaceId,
    collections: [],
  });
  const seriesRemote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) => store.lookup({ kind: "series", workspaceId }),
      [workspaceId],
    ),
    workspaceId,
    collections: [],
  });
  const pendingOutboxRemote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) => store.outbox({ _tag: "Workspace", workspaceId }),
      [workspaceId],
    ),
    workspaceId,
    collections: [],
  });

  return {
    wsRemote,
    contactsRemote,
    priceListRemote,
    bankAccountsRemote,
    seriesRemote,
    pendingOutboxRemote,
  };
}

// The edit route must start from the validated revision even when storage is full.
// Keep one pending replacement per signed-in API runner, outside route params.
const replacements = new WeakMap<ApiRunner, { workspaceId: WorkspaceId; document: DocumentView }>();

const resolveOriginalDoc = (
  mode: DocumentEditorProps["mode"],
  sourceDocId: DocumentId | null,
  state: RemoteHandle<DocumentView>["state"],
  issueBase: DocumentView | null,
): DocumentView | null => {
  if (mode !== "edit" || state._tag !== "Ready") return null;
  return issueBase?.id === sourceDocId ? issueBase : state.value;
};

function useEditorSource(
  props: DocumentEditorProps,
  workspaceId: WorkspaceId,
  issueBase: DocumentView | null,
) {
  const api = useApi();
  const sourceDocId = props.mode === "edit" ? props.documentId : (props.duplicateId ?? null);

  const sourceDocRemote = useScopedStoreRemote({
    call: useMemo(
      () =>
        sourceDocId === null
          ? null
          : getDocument(workspaceId, sourceDocId, props.mode === "edit" ? api : null),
      [workspaceId, sourceDocId, props.mode, api],
    ),
    workspaceId,
    collections: ["documents"],
  });

  const originalDoc = resolveOriginalDoc(props.mode, sourceDocId, sourceDocRemote.state, issueBase);
  const [cachedTemplate, setCachedTemplate] = useState<{
    readonly revision: number;
    readonly seed: TemplateSeed | null;
  } | null>(null);
  const templateContactId =
    (cachedTemplate?.seed ?? null) !== null &&
    originalDoc !== null &&
    originalDoc.status === "draft"
      ? parseContactSnapshot(originalDoc.contact).contactId
      : null;
  const templateContactRemote = useScopedStoreRemote({
    call: useMemo(
      () => (templateContactId === null ? null : getContact(workspaceId, templateContactId)),
      [workspaceId, templateContactId],
    ),
    workspaceId,
    collections: ["contacts"],
  });
  const templateContactArchived =
    templateContactId !== null &&
    templateContactRemote.state._tag === "Ready" &&
    parseContactOption(templateContactRemote.state.value).archived;

  return {
    stageValidatedEdit(document: DocumentView) {
      replacements.set(api, { workspaceId, document });
    },
    sourceDocId,
    sourceDocRemote,
    originalDoc,
    cachedTemplate,
    setCachedTemplate,
    templateContactId,
    templateContactRemote,
    templateContactArchived,
  };
}

function getDocument(workspaceId: WorkspaceId, id: string, api: ApiRunner | null) {
  const pending = api === null ? undefined : replacements.get(api);
  // A cache event can arrive before workspace settings let the editor build its draft.
  // Keep the highest revision seen by this editor across successful refreshes.
  let latest: DocumentView | null = null;
  return Effect.fn("readEditorDocument")(function* (store: LocalStoreService) {
    if (
      api !== null &&
      pending?.workspaceId === workspaceId &&
      pending.document.id === id &&
      replacements.get(api) === pending
    ) {
      replacements.delete(api);
      latest = pending.document;
      return latest;
    }
    return yield* store.get({ collection: "documents", workspaceId, id }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          latest = null;
        }),
      ),
      Effect.map(({ value }) => {
        if (latest === null || latest.revision <= value.revision) latest = value;
        return latest;
      }),
    );
  });
}

const getContact = (workspaceId: WorkspaceId, id: string) => (store: LocalStoreService) =>
  store.get({ collection: "contacts", workspaceId, id }).pipe(Effect.map((got) => got.value));

function useEditorOptions(
  {
    wsRemote,
    contactsRemote,
    priceListRemote,
    bankAccountsRemote,
    seriesRemote,
  }: ReturnType<typeof useWorkspaceEditorQueries>,
  taxRegime: WorkspaceDefaultsView["taxRegime"],
) {
  const workspaceDefaults = useMemo(
    () =>
      parseWorkspaceDefaults(
        wsRemote.state._tag === "Ready" ? wsRemote.state.value : null,
        taxRegime,
      ),
    [wsRemote.state, taxRegime],
  );

  const contacts: ReadonlyArray<ContactOption> = useMemo(
    () =>
      contactsRemote.state._tag === "Ready"
        ? Arr.filter(
            Arr.map(contactsRemote.state.value.items, parseContactOption),
            (c) => !c.archived,
          )
        : [],
    [contactsRemote.state],
  );

  const priceList: ReadonlyArray<PriceListOption> = useMemo(
    () =>
      priceListRemote.state._tag === "Ready"
        ? Arr.filter(Arr.map(priceListRemote.state.value, parsePriceListOption), (p) => !p.archived)
        : [],
    [priceListRemote.state],
  );

  const bankAccounts: ReadonlyArray<BankAccountOption> = useMemo(
    () =>
      bankAccountsRemote.state._tag === "Ready"
        ? Arr.map(bankAccountsRemote.state.value, parseBankAccountOption)
        : [],
    [bankAccountsRemote.state],
  );

  const seriesList = useMemo(
    () => (seriesRemote.state._tag === "Ready" ? seriesRemote.state.value : []),
    [seriesRemote.state],
  );

  return { workspaceDefaults, contacts, priceList, bankAccounts, seriesList };
}

export type EditorReferences = ReturnType<typeof useEditorReferences>;

export function editorReferencesReady(references: EditorReferences) {
  const {
    wsRemote,
    contactsRemote,
    bankAccountsRemote,
    seriesRemote,
    sourceDocId,
    sourceDocRemote,
    originalDoc,
    cachedTemplate,
    templateContactId,
    templateContactRemote,
  } = references;
  return (
    wsRemote.state._tag === "Ready" &&
    contactsRemote.state._tag === "Ready" &&
    bankAccountsRemote.state._tag === "Ready" &&
    seriesRemote.state._tag === "Ready" &&
    (sourceDocId === null ||
      (sourceDocRemote.state._tag === "Ready" && !sourceDocRemote.state.refreshing)) &&
    (originalDoc === null || cachedTemplate?.revision === originalDoc.revision) &&
    (templateContactId === null || templateContactRemote.state._tag === "Ready")
  );
}

export function findEditorContact({
  contacts,
  id,
}: {
  readonly contacts: ReadonlyArray<ContactOption>;
  readonly id: ContactId | null | undefined;
}) {
  return Option.getOrNull(Arr.findFirst(contacts, (contact) => contact.id === id));
}
