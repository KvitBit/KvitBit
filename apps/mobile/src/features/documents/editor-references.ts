import type { ContactId, DocumentView, WorkspaceId } from "@kvitbit/domain/contract";
import type { KvitbitApiClient } from "@kvitbit/ui-port/api/transport";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { useCallback, useMemo, useState } from "react";
import { useRemote } from "../../runtime/api-runtime";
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
  props,
  workspaceId,
  taxRegime,
}: {
  readonly props: DocumentEditorProps;
  readonly workspaceId: WorkspaceId;
  readonly taxRegime: WorkspaceDefaultsView["taxRegime"];
}) {
  const workspace = useWorkspaceEditorQueries(workspaceId);
  const source = useEditorSource(props, workspaceId);
  const options = useEditorOptions(workspace, taxRegime);
  const { wsRemote, contactsRemote, bankAccountsRemote, seriesRemote } = workspace;
  return { wsRemote, contactsRemote, bankAccountsRemote, seriesRemote, ...source, ...options };
}

function useWorkspaceEditorQueries(workspaceId: WorkspaceId) {
  const wsRemote = useRemote(
    useCallback(
      (api: KvitbitApiClient) => api.workspace.current({ params: { workspaceId } }),
      [workspaceId],
    ),
  );
  const contactsRemote = useRemote(
    useCallback(
      (api: KvitbitApiClient) =>
        api.contacts.search({ params: { workspaceId }, query: { limit: 100 } }),
      [workspaceId],
    ),
  );
  const priceListRemote = useRemote(
    useCallback(
      (api: KvitbitApiClient) => api.priceList.list({ params: { workspaceId }, query: {} }),
      [workspaceId],
    ),
  );
  const bankAccountsRemote = useRemote(
    useCallback(
      (api: KvitbitApiClient) => api.workspace.listBankAccounts({ params: { workspaceId } }),
      [workspaceId],
    ),
  );
  const seriesRemote = useRemote(
    useCallback(
      (api: KvitbitApiClient) => api.workspace.listSeries({ params: { workspaceId } }),
      [workspaceId],
    ),
  );

  return { wsRemote, contactsRemote, priceListRemote, bankAccountsRemote, seriesRemote };
}

function useEditorSource(props: DocumentEditorProps, workspaceId: WorkspaceId) {
  const sourceDocId = props.mode === "edit" ? props.documentId : (props.duplicateId ?? null);

  const sourceDocRemote = useRemote(
    useMemo(
      () =>
        sourceDocId === null
          ? null
          : (api: KvitbitApiClient) =>
              api.documents.get({
                params: { workspaceId, documentId: sourceDocId },
              }),
      [workspaceId, sourceDocId],
    ),
  );

  const originalDoc: DocumentView | null =
    props.mode === "edit" && sourceDocRemote.state._tag === "Ready"
      ? sourceDocRemote.state.value
      : null;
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
  const templateContactRemote = useRemote(
    useMemo(
      () =>
        templateContactId === null
          ? null
          : (api: KvitbitApiClient) =>
              api.contacts.get({
                params: { workspaceId, contactId: templateContactId },
              }),
      [workspaceId, templateContactId],
    ),
  );
  const templateContactArchived =
    templateContactId !== null &&
    templateContactRemote.state._tag === "Ready" &&
    parseContactOption(templateContactRemote.state.value).archived;

  return {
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
