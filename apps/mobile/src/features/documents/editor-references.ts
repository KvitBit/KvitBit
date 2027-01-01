import type { ContactId, DocumentId, DocumentView, WorkspaceId } from "@kvitbit/domain/contract";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useMemo } from "react";
import { type RemoteHandle, useScopedStoreRemote } from "../../runtime/api-runtime";
import { type ScopedEditorHandoff, useEditorHandoff } from "../shared/editor-handoff-context";
import { workspaceOutbox } from "../shared/use-pending-records";
import {
  type BankAccountOption,
  type ContactOption,
  type PriceListOption,
  parseBankAccountOption,
  parseContactOption,
  parsePriceListOption,
  parseWorkspaceDefaults,
  type WorkspaceDefaultsView,
} from "./codecs";
import type { DocumentEditorProps } from "./editor-state";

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
      (store: LocalStoreService) => workspaceOutbox({ store, workspaceId }),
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
  const handoff = useEditorHandoff();
  const sourceDocId = props.mode === "edit" ? props.documentId : (props.duplicateId ?? null);

  const sourceDocRemote = useScopedStoreRemote({
    call: useMemo(
      () =>
        sourceDocId === null
          ? null
          : getDocument(
              workspaceId,
              sourceDocId,
              props.mode === "edit" ? handoff.consumeValidatedEdit : null,
            ),
      [workspaceId, sourceDocId, props.mode, handoff.consumeValidatedEdit],
    ),
    workspaceId,
    collections: ["documents"],
  });

  const originalDoc = resolveOriginalDoc(props.mode, sourceDocId, sourceDocRemote.state, issueBase);

  return {
    stageValidatedEdit(document: DocumentView) {
      handoff.stageValidatedEdit({ workspaceId, document });
    },
    sourceDocId,
    sourceDocRemote,
    originalDoc,
  };
}

function getDocument(
  workspaceId: WorkspaceId,
  id: string,
  consumeValidatedEdit: ScopedEditorHandoff["consumeValidatedEdit"] | null,
) {
  // A cache event can arrive before workspace settings let the editor build its draft.
  // Keep the highest revision seen by this editor across successful refreshes.
  let latest: DocumentView | null = null;
  return Effect.fn("readEditorDocument")(function* (store: LocalStoreService) {
    const staged = consumeValidatedEdit?.(workspaceId, id) ?? null;
    if (staged !== null) {
      latest = staged;
      return latest;
    }
    return yield* store.get({ collection: "documents", workspaceId, id }).pipe(
      Effect.tapError((error) =>
        Effect.logDebug("Editor document read failed", error).pipe(
          Effect.andThen(
            Effect.sync(() => {
              latest = null;
            }),
          ),
        ),
      ),
      Effect.map(({ value }) => {
        if (latest === null || latest.revision <= value.revision) latest = value;
        return latest;
      }),
    );
  });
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
  } = references;
  return (
    wsRemote.state._tag === "Ready" &&
    contactsRemote.state._tag === "Ready" &&
    bankAccountsRemote.state._tag === "Ready" &&
    seriesRemote.state._tag === "Ready" &&
    (sourceDocId === null ||
      (sourceDocRemote.state._tag === "Ready" && !sourceDocRemote.state.refreshing))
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
