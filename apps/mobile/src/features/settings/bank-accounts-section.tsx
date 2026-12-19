import {
  type BankAccountId,
  BankAccountInput,
  type BankMailFeedView,
  type CurrencyCode,
  type WorkspaceId,
  type WorkspaceSlug,
} from "@kvitbit/domain/contract";
import { idempotencyHeaders, ifMatchHeaders, inWorkspace } from "@kvitbit/ui-port/api";
import { formatBankAccount } from "@kvitbit/ui-port/format";
import type { LocalStoreService, OnlineClient } from "@kvitbit/ui-port/local";
import { roleCan } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import Mail from "lucide-react-native/icons/mail";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi, useRemote, useScopedStoreRemote } from "../../runtime/api-runtime";
import { runRequestIntent } from "../../runtime/request-intent";
import { useSession } from "../../session/session-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  CurrencySelect,
  EmptyState,
  ListSkeleton,
  RemoteView,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { requestOwner } from "../request-owner";
import { AutosaveStatus } from "../shared/autosave-status";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
  useAutosaveRefresh,
  whileCurrent,
} from "../shared/use-autosave";
import { forkFeatureEffect } from "../ui-effect";
import { indexFeedsByAccount, upsertFeed } from "./bank-mail-feed-model";
import { BankMailFeedPanel } from "./bank-mail-feed-panel";
import { canEditWorkspaceSettings } from "./permissions";
import {
  type FormErrorState,
  fieldErrorText,
  formErrorFrom,
  noFormError,
} from "./settings-feedback";
import { type BankAccountData, parseBankAccountView } from "./workspace-data";

interface BankAccountDraft {
  readonly editing?: { readonly id: BankAccountId; readonly revision: number };
  readonly name: string;
  readonly iban: string;
  readonly bic: string;
  readonly currency: string;
  readonly isDefault: boolean;
}

interface ExistingBankAccountDraft extends BankAccountDraft {
  readonly editing: { readonly id: BankAccountId; readonly revision: number };
}

/** Settings -> Bank accounts (flow 10.3): CRUD, default per currency, replacement on removal. */
export function BankAccountsSection() {
  const { workspace } = useWorkspace();
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();

  const editable = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const canViewFeeds = roleCan(workspace.role, "workspace.settings");
  const remote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store.lookup({ kind: "bankAccounts", workspaceId: workspace.id, policy: "networkFirst" }),
      [workspace.id],
    ),
    workspaceId: workspace.id,
    collections: [],
  });
  const feeds = useWorkspaceFeeds(workspace.id, canViewFeeds);

  const refreshList = useAutosaveRefresh(remote.reload);
  const reloadAfterConflict = useAutosaveRefresh(
    useCallback(
      () =>
        remote.reloadWith((store) =>
          store.lookup({ kind: "bankAccounts", workspaceId: workspace.id, policy: "serverOnly" }),
        ),
      [remote.reloadWith, workspace.id],
    ),
  );
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);
  const readyAccounts = remote.state._tag === "Ready" ? remote.state.value : null;
  const parsedAccounts = useMemo(
    () => (readyAccounts === null ? [] : Arr.filterMap(readyAccounts, parseBankAccountView)),
    [readyAccounts],
  );
  const optimisticAccounts = useOptimisticDefaultAccounts(workspace.id, parsedAccounts);

  const feedback = { i18n, overlay, reload: remote.reload, setErrorState };
  const editor = useBankAccountEditor(
    api,
    workspace.id,
    editable,
    feedback,
    optimisticAccounts.controls,
  );
  const removal = useBankAccountRemoval(api, workspace.id, editable, {
    ...feedback,
    onRemoved: (id) => {
      editor.clearIfEditing(id);
      feeds.clearIfSelected(id);
    },
  });

  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<ListSkeleton rows={3} showLeading={false} />}
    >
      {() => (
        <BankAccountsBody
          api={api}
          workspaceId={workspace.id}
          workspaceSlug={workspace.slug}
          accounts={optimisticAccounts.accounts}
          editable={editable}
          canViewFeeds={canViewFeeds}
          feedsByAccount={feeds.byAccount}
          feedAccountId={feeds.selectedId}
          onToggleFeed={feeds.toggle}
          onFeedChanged={feeds.onChanged}
          editor={editor}
          removal={removal}
          errorState={errorState}
          setErrorState={setErrorState}
          onReload={refreshList}
          onConflictReload={reloadAfterConflict}
        />
      )}
    </RemoteView>
  );
}

function useWorkspaceFeeds(workspaceId: WorkspaceId, canViewFeeds: boolean) {
  const feedsRemote = useRemote(
    useMemo(
      () =>
        canViewFeeds
          ? (client: OnlineClient) => client.bankMovements.listFeeds({ params: { workspaceId } })
          : null,
      [canViewFeeds, workspaceId],
    ),
  );
  const byAccount = useMemo(
    () =>
      feedsRemote.state._tag === "Ready" ? indexFeedsByAccount(feedsRemote.state.value) : new Map(),
    [feedsRemote.state],
  );
  const [selectedId, setSelectedId] = useState<BankAccountId | null>(null);
  const toggle = useCallback(
    (id: BankAccountId) => setSelectedId((current) => (current === id ? null : id)),
    [],
  );
  const clearIfSelected = useCallback(
    (id: BankAccountId) => setSelectedId((current) => (current === id ? null : current)),
    [],
  );
  const feedsRef = useRef<ReadonlyArray<BankMailFeedView> | null>(null);
  if (feedsRemote.state._tag === "Ready") feedsRef.current = feedsRemote.state.value;
  const setFeedsRef = useRef(feedsRemote.set);
  setFeedsRef.current = feedsRemote.set;
  const onChanged = useCallback((updated: BankMailFeedView) => {
    const current = feedsRef.current;
    if (current === null) return;
    const next = upsertFeed({ feeds: current, updated });
    feedsRef.current = next;
    setFeedsRef.current(next);
  }, []);
  return { byAccount, selectedId, toggle, clearIfSelected, onChanged };
}

function BankAccountsBody({
  api,
  workspaceId,
  workspaceSlug,
  accounts,
  editable,
  canViewFeeds,
  feedsByAccount,
  feedAccountId,
  onToggleFeed,
  onFeedChanged,
  editor,
  removal,
  errorState,
  setErrorState,
  onReload,
  onConflictReload,
}: {
  api: ApiRunner;
  workspaceId: WorkspaceId;
  workspaceSlug: WorkspaceSlug;
  accounts: readonly BankAccountData[];
  editable: boolean;
  canViewFeeds: boolean;
  feedsByAccount: ReadonlyMap<BankAccountId, BankMailFeedView>;
  feedAccountId: BankAccountId | null;
  onToggleFeed: (id: BankAccountId) => void;
  onFeedChanged: (feed: BankMailFeedView) => void;
  editor: ReturnType<typeof useBankAccountEditor>;
  removal: ReturnType<typeof useBankAccountRemoval>;
  errorState: FormErrorState;
  setErrorState: (error: FormErrorState) => void;
  onReload: () => void;
  onConflictReload: () => void;
}) {
  const { t } = useI18n();
  const { replacementTarget } = removal;
  const { draft } = editor;
  const editing = draft?.editing;
  const latestAccount =
    editing === undefined
      ? null
      : Option.getOrNull(Arr.findFirst(accounts, (account) => account.id === editing.id));
  const selectedFeedAccount =
    feedAccountId === null
      ? null
      : Option.getOrNull(Arr.findFirst(accounts, (account) => account.id === feedAccountId));

  return (
    <View className="gap-4">
      {!editable && <Banner text={t("settings.readOnly")} tone="info" />}
      {errorState.banner !== null && <Banner text={errorState.banner} tone="error" />}
      {replacementTarget !== null && (
        <ReplacementCard accounts={accounts} target={replacementTarget} removal={removal} />
      )}
      <BankAccountList
        accounts={accounts}
        editable={editable}
        canViewFeeds={canViewFeeds}
        feedsByAccount={feedsByAccount}
        feedAccountId={feedAccountId}
        onToggleFeed={onToggleFeed}
        editor={editor}
        removal={removal}
      />
      {canViewFeeds && selectedFeedAccount !== null && (
        <BankMailFeedPanel
          key={selectedFeedAccount.id}
          workspaceId={workspaceId}
          workspaceSlug={workspaceSlug}
          account={selectedFeedAccount}
          editable={editable}
          initialFeed={feedsByAccount.get(selectedFeedAccount.id)}
          onFeedChanged={onFeedChanged}
        />
      )}
      {editable && draft !== null && editing !== undefined && (
        <BankAccountAutosaveForm
          key={`${editing.id}-${editor.seedVersion}`}
          api={api}
          workspaceId={workspaceId}
          initialDraft={{ ...draft, editing }}
          latestAccount={latestAccount}
          errorState={errorState}
          setErrorState={setErrorState}
          onSaved={onReload}
          onReload={onConflictReload}
        />
      )}
      {editable && draft !== null && editing === undefined && (
        <BankAccountCreateForm draft={draft} editor={editor} errorState={errorState} />
      )}
    </View>
  );
}

interface BankAccountFeedback {
  readonly i18n: I18n;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly reload: () => void;
  readonly setErrorState: (error: FormErrorState) => void;
}

interface OptimisticDefault {
  readonly id: BankAccountId;
  readonly confirmed: boolean;
  readonly revision?: number | undefined;
}

interface OptimisticDefaultControls {
  readonly begin: (account: BankAccountData) => number;
  readonly confirm: (account: BankAccountData, seq: number, revision?: number) => void;
  readonly rollback: (currency: CurrencyCode, seq: number) => void;
}

function applyOptimisticDefaults(
  accounts: ReadonlyArray<BankAccountData>,
  optimistic: ReadonlyMap<CurrencyCode, OptimisticDefault>,
): ReadonlyArray<BankAccountData> {
  if (optimistic.size === 0) return accounts;
  return Arr.map(accounts, (account) => {
    const entry = optimistic.get(account.currency);
    if (entry === undefined) return account;
    const isDefault = account.id === entry.id;
    const revision = isDefault && entry.revision !== undefined ? entry.revision : account.revision;
    return account.isDefault === isDefault && account.revision === revision
      ? account
      : { ...account, isDefault, revision };
  });
}

function clearConfirmedDefaults(
  current: ReadonlyMap<CurrencyCode, OptimisticDefault>,
): ReadonlyMap<CurrencyCode, OptimisticDefault> {
  let changed = false;
  const next = new Map<CurrencyCode, OptimisticDefault>();
  for (const [currency, entry] of current) {
    if (entry.confirmed) changed = true;
    else next.set(currency, entry);
  }
  return changed ? next : current;
}

function useOptimisticDefaultAccounts(
  workspaceId: WorkspaceId,
  parsedAccounts: ReadonlyArray<BankAccountData>,
) {
  const [optimisticDefaults, setOptimisticDefaults] = useState<
    ReadonlyMap<CurrencyCode, OptimisticDefault>
  >(() => new Map());
  const currencySeqRef = useRef(new Map<CurrencyCode, number>());
  const lastWorkspaceRef = useRef(workspaceId);
  const lastLoadedRef = useRef(parsedAccounts);

  useEffect(() => {
    if (lastWorkspaceRef.current !== workspaceId) {
      lastWorkspaceRef.current = workspaceId;
      lastLoadedRef.current = parsedAccounts;
      currencySeqRef.current.clear();
      setOptimisticDefaults(new Map());
      return;
    }
    if (lastLoadedRef.current === parsedAccounts) return;
    lastLoadedRef.current = parsedAccounts;
    setOptimisticDefaults(clearConfirmedDefaults);
  }, [workspaceId, parsedAccounts]);

  const accounts = useMemo(
    () => applyOptimisticDefaults(parsedAccounts, optimisticDefaults),
    [parsedAccounts, optimisticDefaults],
  );

  const controls = useMemo<OptimisticDefaultControls>(
    () => ({
      begin: (account) => {
        const seq = (currencySeqRef.current.get(account.currency) ?? 0) + 1;
        currencySeqRef.current.set(account.currency, seq);
        setOptimisticDefaults((current) => {
          const next = new Map(current);
          next.set(account.currency, { id: account.id, confirmed: false });
          return next;
        });
        return seq;
      },
      confirm: (account, seq, revision) => {
        if (currencySeqRef.current.get(account.currency) !== seq) return;
        setOptimisticDefaults((current) => {
          const next = new Map(current);
          next.set(account.currency, { id: account.id, confirmed: true, revision });
          return next;
        });
      },
      rollback: (currency, seq) => {
        if (currencySeqRef.current.get(currency) !== seq) return;
        setOptimisticDefaults((current) => {
          if (!current.has(currency)) return current;
          const next = new Map(current);
          next.delete(currency);
          return next;
        });
      },
    }),
    [],
  );

  return { accounts, controls };
}

function useBankAccountEditor(
  api: ApiRunner,
  workspaceId: WorkspaceId,
  editable: boolean,
  { i18n, overlay, reload, setErrorState }: BankAccountFeedback,
  optimisticDefault: OptimisticDefaultControls,
) {
  const { t } = i18n;
  const { state: session } = useSession();
  const [draft, setDraft] = useState<BankAccountDraft | null>(null);
  const [seedVersion, setSeedVersion] = useState(0);
  const [saving, setSaving] = useState(false);

  const openCreate = () => {
    setDraft(emptyDraft());
    setErrorState(noFormError);
  };

  const openEdit = (account: BankAccountData) => {
    setDraft(draftFromAccount(account));
    setErrorState(noFormError);
  };

  const clearIfEditing = (id: BankAccountId) => {
    setDraft((current) => (current?.editing?.id === id ? null : current));
  };

  const syncUpdatedAccount = (account: BankAccountData) => {
    setDraft((current) => {
      if (current?.editing?.id !== account.id) return current;
      setSeedVersion((v) => v + 1);
      return draftFromAccount(account);
    });
  };

  const handleCreate = Effect.fn("bank-accounts-section.handleCreate")(function* () {
    if (!editable || draft === null || draft.editing !== undefined || saving === true) return;
    if (session.status !== "signed-in") return;
    const owner = requestOwner([api.origin, session.user.id, workspaceId]);
    if (owner === null) return;
    setSaving(true);
    setErrorState(noFormError);
    const result = yield* createBankAccount(api, workspaceId, owner, draft);
    setSaving(false);
    if (result._tag !== "Ok") {
      setErrorState(formErrorFrom(result.error, i18n));
      return;
    }
    setDraft(null);
    reload();
    overlay.toast(t("common.toast.saved"));
  });

  const handleMakeDefault = useMakeDefaultBankAccount(
    api,
    workspaceId,
    editable,
    { i18n, overlay, reload, setErrorState },
    syncUpdatedAccount,
    optimisticDefault,
  );

  return {
    draft,
    setDraft,
    seedVersion,
    saving,
    openCreate,
    openEdit,
    clearIfEditing,
    handleCreate,
    handleMakeDefault,
  };
}

function useMakeDefaultBankAccount(
  api: ApiRunner,
  workspaceId: WorkspaceId,
  editable: boolean,
  { i18n, reload, setErrorState }: BankAccountFeedback,
  syncUpdatedAccount: (account: BankAccountData) => void,
  optimisticDefault: OptimisticDefaultControls,
) {
  return Effect.fn("bank-accounts-section.handleMakeDefault")(function* (account: BankAccountData) {
    if (!editable) return;
    setErrorState(noFormError);
    const seq = optimisticDefault.begin(account);
    const result = yield* makeAccountDefault(api, workspaceId, account);
    if (result._tag !== "Ok") {
      optimisticDefault.rollback(account.currency, seq);
      setErrorState(formErrorFrom(result.error, i18n));
      return;
    }
    const parsed = Result.getOrUndefined(parseBankAccountView(result.value));
    optimisticDefault.confirm(account, seq, parsed?.revision);
    if (parsed !== undefined) syncUpdatedAccount(parsed);
    reload();
  });
}

function emptyDraft(): BankAccountDraft {
  return {
    name: "",
    iban: "",
    bic: "",
    currency: "CZK",
    isDefault: false,
  };
}

function draftFromAccount(account: BankAccountData): ExistingBankAccountDraft {
  return {
    editing: { id: account.id, revision: account.revision },
    name: account.name ?? "",
    iban: account.iban,
    bic: account.bic ?? "",
    currency: account.currency,
    isDefault: account.isDefault,
  };
}

function bankAccountInput(draft: BankAccountDraft): BankAccountInput {
  return BankAccountInput.make({
    name: Str.trim(draft.name) || null,
    iban: Str.toUpperCase(Str.replace(/\s+/g, "")(draft.iban)),
    bic: Str.toUpperCase(Str.trim(draft.bic)) || null,
    currency: Str.toUpperCase(Str.trim(draft.currency)),
    isDefault: draft.isDefault,
  });
}

function createBankAccount(
  api: ApiRunner,
  workspaceId: WorkspaceId,
  owner: string,
  draft: BankAccountDraft,
) {
  const payload = bankAccountInput(draft);
  return Effect.promise(() =>
    runRequestIntent(owner, "workspace/createBankAccount", payload, (key) =>
      api.run((client) =>
        client.workspace.createBankAccount({
          params: inWorkspace(workspaceId),
          headers: idempotencyHeaders(key),
          payload,
        }),
      ),
    ),
  );
}

function makeAccountDefault(api: ApiRunner, workspaceId: WorkspaceId, account: BankAccountData) {
  const payload = BankAccountInput.make({
    name: account.name,
    iban: account.iban,
    bic: account.bic,
    currency: account.currency,
    isDefault: true,
  });
  return updateBankAccount(api, workspaceId, account.id, account.revision, payload);
}

function updateBankAccount(
  api: ApiRunner,
  workspaceId: WorkspaceId,
  bankAccountId: BankAccountId,
  revision: number,
  payload: BankAccountInput,
) {
  return Effect.promise(() =>
    api.run((client) =>
      client.workspace.updateBankAccount({
        params: inWorkspace(workspaceId, { bankAccountId }),
        headers: ifMatchHeaders(revision),
        payload,
      }),
    ),
  );
}

function useBankAccountRemoval(
  api: ApiRunner,
  workspaceId: WorkspaceId,
  editable: boolean,
  {
    i18n,
    overlay,
    reload,
    setErrorState,
    onRemoved,
  }: BankAccountFeedback & { readonly onRemoved: (id: BankAccountId) => void },
) {
  const { t } = i18n;
  const [removingId, setRemovingId] = useState<BankAccountId | null>(null);
  const [replacementTarget, setReplacementTarget] = useState<BankAccountData | null>(null);
  const [replacementId, setReplacementId] = useState<BankAccountId | null>(null);

  const clearReplacement = () => {
    setReplacementTarget(null);
    setReplacementId(null);
  };

  const performRemove = Effect.fn("bank-accounts-section.performRemove")(function* (
    account: BankAccountData,
    replacement?: BankAccountId,
  ) {
    setRemovingId(account.id);
    setErrorState(noFormError);
    const result = yield* Effect.promise(() =>
      api.run((client) =>
        client.workspace.removeBankAccount({
          params: inWorkspace(workspaceId, { bankAccountId: account.id }),
          headers: ifMatchHeaders(account.revision),
          query: replacement === undefined ? {} : { replacement },
        }),
      ),
    );
    setRemovingId(null);
    if (result._tag === "Ok") {
      onRemoved(account.id);
      clearReplacement();
      reload();
      overlay.toast(t("common.toast.deleted"));
      return;
    }
    if (result.error._tag === "Conflict" && replacement === undefined) {
      setReplacementTarget(account);
    }
    setErrorState(formErrorFrom(result.error, i18n));
  });

  const handleRemove = Effect.fn("bank-accounts-section.handleRemove")(function* (
    account: BankAccountData,
  ) {
    if (!editable) return;
    const ok = yield* Effect.promise(() =>
      overlay.confirm({
        title: t("settings.bankAccounts.removeTitle"),
        body: account.name ?? account.iban,
        confirmLabel: t("common.action.remove"),
        cancelLabel: t("common.action.cancel"),
        destructive: true,
      }),
    );
    if (!ok) return;
    yield* performRemove(account);
  });

  return {
    removingId,
    replacementTarget,
    replacementId,
    setReplacementId,
    clearReplacement,
    performRemove,
    handleRemove,
  };
}

interface BankAccountListProps {
  readonly accounts: ReadonlyArray<BankAccountData>;
  readonly editable: boolean;
  readonly canViewFeeds: boolean;
  readonly feedsByAccount: ReadonlyMap<BankAccountId, BankMailFeedView>;
  readonly feedAccountId: BankAccountId | null;
  readonly onToggleFeed: (id: BankAccountId) => void;
  readonly editor: ReturnType<typeof useBankAccountEditor>;
  readonly removal: ReturnType<typeof useBankAccountRemoval>;
}

function ReplacementCard({
  accounts,
  target,
  removal,
}: Pick<BankAccountListProps, "accounts" | "removal"> & {
  readonly target: BankAccountData;
}) {
  const { t, local } = useI18n();
  const { replacementId, setReplacementId, removingId, performRemove, clearReplacement } = removal;
  const replacementChoices = Arr.filter(
    accounts,
    (account) => account.id !== target.id && account.currency === target.currency,
  );
  return (
    <Card>
      <Text variant="titleSmall">{t("settings.bankAccounts.replacement")}</Text>
      {replacementChoices.length === 0 ? (
        <Text variant="meta" color="onSurfaceVariant">
          {local({
            cs: `Přidejte nejprve jiný účet v měně ${target.currency}.`,
            en: `Add another ${target.currency} account first to replace this one.`,
            pl: `Najpierw dodaj inny rachunek w walucie ${target.currency}, który zastąpi ten.`,
            sk: `Najprv pridajte iný účet v mene ${target.currency}, ktorý tento nahradí.`,
            uk: `Спочатку додайте інший банківський рахунок у валюті ${target.currency}, щоб замінити цей.`,
            vi: `Hãy thêm một tài khoản ${target.currency} khác trước để thay thế tài khoản này.`,
          })}
        </Text>
      ) : (
        <>
          <SegmentedChoice<BankAccountId>
            value={replacementId}
            choices={Arr.map(replacementChoices, (a) => ({
              value: a.id,
              label: a.name ?? a.iban,
            }))}
            onChange={setReplacementId}
          />
          <View className="flex-row flex-wrap items-center gap-2">
            <Button
              kind="danger"
              label={t("common.action.remove")}
              disabled={replacementId === null}
              busy={removingId === target.id}
              onPress={() =>
                replacementId !== null && forkFeatureEffect(performRemove(target, replacementId))
              }
            />
            <Button kind="text" label={t("common.action.cancel")} onPress={clearReplacement} />
          </View>
        </>
      )}
    </Card>
  );
}

function BankAccountList({
  accounts,
  editable,
  canViewFeeds,
  feedsByAccount,
  feedAccountId,
  onToggleFeed,
  editor,
  removal,
}: BankAccountListProps) {
  const { t } = useI18n();
  const { openCreate } = editor;
  return accounts.length === 0 ? (
    <EmptyState
      title={t("settings.bankAccounts.title")}
      body={t("settings.bankAccounts.empty")}
      {...(editable
        ? { action: { label: t("settings.bankAccounts.add"), onPress: openCreate } }
        : {})}
    />
  ) : (
    <Section
      title={t("settings.bankAccounts.title")}
      action={
        editable ? (
          <Button
            testID="bank-account-add"
            kind="tonal"
            icon={Plus}
            label={t("settings.bankAccounts.add")}
            onPress={openCreate}
          />
        ) : undefined
      }
    >
      {Arr.map(accounts, (account) => (
        <BankAccountCard
          key={account.id}
          account={account}
          editable={editable}
          canViewFeeds={canViewFeeds}
          feed={feedsByAccount.get(account.id)}
          feedOpen={feedAccountId === account.id}
          onToggleFeed={() => onToggleFeed(account.id)}
          editor={editor}
          removal={removal}
        />
      ))}
    </Section>
  );
}

function BankAccountCard({
  account,
  editable,
  canViewFeeds,
  feed,
  feedOpen,
  onToggleFeed,
  editor,
  removal,
}: Pick<BankAccountListProps, "editable" | "canViewFeeds" | "editor" | "removal"> & {
  readonly account: BankAccountData;
  readonly feed: BankMailFeedView | undefined;
  readonly feedOpen: boolean;
  readonly onToggleFeed: () => void;
}) {
  const { t } = useI18n();
  const { openEdit, handleMakeDefault } = editor;
  const { removingId, handleRemove } = removal;
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <View className="flex-1">
          <Text variant="titleSmall">
            {account.name ?? formatBankAccount(account) ?? account.iban}
          </Text>
          <Text variant="meta" color="onSurfaceVariant" numeric>
            {formatBankAccount(account) ?? account.iban}
            {account.bic === null ? "" : ` · ${account.bic}`}
          </Text>
        </View>
        <Badge label={account.currency} tone="info" />
      </View>
      <View className="flex-row flex-wrap items-center gap-2">
        {account.isDefault && (
          <Badge
            label={t("settings.bankAccounts.default", {
              currency: account.currency,
            })}
            tone="success"
          />
        )}
        {feed !== undefined && (
          <Badge
            label={
              feed.enabled
                ? t("settings.bankMailFeed.title")
                : t("enum.bankMailInboundOutcome.feed_disabled")
            }
            tone={feed.enabled ? "success" : "neutral"}
          />
        )}
      </View>
      {(editable || canViewFeeds) && (
        <View className="flex-row flex-wrap items-center gap-2">
          {canViewFeeds && (
            <Button
              testID={`bank-account-feed-${account.id}`}
              kind={feedOpen ? "filled" : "tonal"}
              icon={Mail}
              label={t("settings.bankMailFeed.title")}
              onPress={onToggleFeed}
            />
          )}
          {editable && (
            <>
              <Button
                kind="outlined"
                label={t("common.action.edit")}
                onPress={() => openEdit(account)}
              />
              {!account.isDefault && (
                <Button
                  kind="text"
                  label={t("settings.bankAccounts.makeDefault", {
                    currency: account.currency,
                  })}
                  onPress={() => forkFeatureEffect(handleMakeDefault(account))}
                />
              )}
              <Button
                kind="text"
                icon={Trash2}
                label={t("common.action.remove")}
                busy={removingId === account.id}
                onPress={() => forkFeatureEffect(handleRemove(account))}
              />
            </>
          )}
        </View>
      )}
    </Card>
  );
}

function BankAccountAutosaveForm({
  api,
  workspaceId,
  initialDraft,
  latestAccount,
  errorState,
  setErrorState,
  onSaved,
  onReload,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly initialDraft: ExistingBankAccountDraft;
  readonly latestAccount: BankAccountData | null;
  readonly errorState: FormErrorState;
  readonly setErrorState: (error: FormErrorState) => void;
  readonly onSaved: () => void;
  readonly onReload: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const [draft, setDraft] = useState<ExistingBankAccountDraft>(initialDraft);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [pendingReload, setPendingReload] = useState(false);
  const reloadingFromRef = useRef<BankAccountData | null>(null);

  useEffect(() => {
    if (pendingReload === false || latestAccount === null) return;
    if (latestAccount === reloadingFromRef.current) return;
    setPendingReload(false);
    reloadingFromRef.current = null;
    const next = draftFromAccount(latestAccount);
    draftRef.current = next;
    setDraft(next);
    setErrorState(noFormError);
  }, [latestAccount, pendingReload, setErrorState]);

  const autosave = useAutosave<ExistingBankAccountDraft, number>({
    adapter: {
      write: Effect.fnUntraced(function* (
        current: ExistingBankAccountDraft,
        isCurrent: () => boolean,
      ): Effect.fn.Return<AutosaveAdapterResult<number>> {
        const publishError = whileCurrent(isCurrent)(setErrorState);
        publishError(noFormError);
        const result = yield* updateBankAccount(
          api,
          workspaceId,
          current.editing.id,
          current.editing.revision,
          bankAccountInput(current),
        );
        if (result._tag === "Ok") {
          const parsed = Result.getOrUndefined(parseBankAccountView(result.value));
          onSaved();
          return { _tag: "Confirmed", value: parsed?.revision };
        }
        publishError(formErrorFrom(result.error, i18n));
        return autosaveOutcomeFromError(result.error);
      }),
    },
    getPayload: () => draftRef.current,
    validate: () => ({ valid: Str.trim(draftRef.current.iban) !== "" }),
    onAcknowledged: (revision) => {
      const current = draftRef.current;
      draftRef.current = { ...current, editing: { ...current.editing, revision } };
    },
    onConfirmed: () => setDraft(draftRef.current),
  });

  const handleChange = (next: BankAccountDraft, kind: "text" | "discrete") => {
    const updated: ExistingBankAccountDraft = { ...next, editing: draftRef.current.editing };
    draftRef.current = updated;
    setDraft(updated);
    autosave.markDirty(kind);
  };

  const handleReload = () => {
    reloadingFromRef.current = latestAccount;
    setPendingReload(true);
    onReload();
    autosave.markReloaded();
  };

  return (
    <Section title={t("common.action.edit")}>
      <Card>
        <BankAccountFields
          draft={draft}
          errorState={errorState}
          onChangeTextField={(next) => handleChange(next, "text")}
          onChangeDiscreteField={(next) => handleChange(next, "discrete")}
          onBlurTextField={autosave.flush}
        />
        <AutosaveStatus state={autosave.state} onRetry={autosave.retry} onReload={handleReload} />
      </Card>
    </Section>
  );
}

function BankAccountCreateForm({
  draft,
  editor,
  errorState,
}: {
  readonly draft: BankAccountDraft;
  readonly editor: ReturnType<typeof useBankAccountEditor>;
  readonly errorState: FormErrorState;
}) {
  const { t } = useI18n();
  const { setDraft, saving, handleCreate } = editor;
  return (
    <Section title={t("settings.bankAccounts.add")}>
      <Card>
        <BankAccountFields
          draft={draft}
          errorState={errorState}
          onChangeTextField={setDraft}
          onChangeDiscreteField={setDraft}
        />
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            testID="bank-account-save"
            kind="filled"
            label={t("settings.bankAccounts.add")}
            busy={saving}
            disabled={Str.trim(draft.iban) === ""}
            onPress={() => forkFeatureEffect(handleCreate())}
          />
        </View>
      </Card>
    </Section>
  );
}

function BankAccountFields({
  draft,
  errorState,
  onChangeTextField,
  onChangeDiscreteField,
  onBlurTextField,
}: {
  readonly draft: BankAccountDraft;
  readonly errorState: FormErrorState;
  readonly onChangeTextField: (draft: BankAccountDraft) => void;
  readonly onChangeDiscreteField: (draft: BankAccountDraft) => void;
  readonly onBlurTextField?: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <>
      <TextField
        label={t("settings.bankAccounts.label")}
        value={draft.name}
        error={fieldErrorText(errorState, ["name"], i18n)}
        onChangeText={(name) => onChangeTextField({ ...draft, name })}
        onBlur={onBlurTextField}
      />
      <TextField
        label={t("common.field.iban")}
        value={draft.iban}
        autoCapitalize="characters"
        error={fieldErrorText(errorState, ["iban"], i18n)}
        onChangeText={(iban) => onChangeTextField({ ...draft, iban })}
        onBlur={onBlurTextField}
      />
      <TextField
        label={t("common.field.bic")}
        value={draft.bic}
        autoCapitalize="characters"
        error={fieldErrorText(errorState, ["bic"], i18n)}
        onChangeText={(bic) => onChangeTextField({ ...draft, bic })}
        onBlur={onBlurTextField}
      />
      <CurrencySelect
        label={t("common.field.currency")}
        value={draft.currency}
        onChange={(currency) => onChangeDiscreteField({ ...draft, currency })}
      />
      <SwitchRow
        label={t("settings.bankAccounts.makeDefault", {
          currency: draft.currency || "CZK",
        })}
        value={draft.isDefault}
        onChange={(isDefault) => onChangeDiscreteField({ ...draft, isDefault })}
      />
    </>
  );
}
