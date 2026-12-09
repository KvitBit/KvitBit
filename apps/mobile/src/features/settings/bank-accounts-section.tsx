import { type BankAccountId, BankAccountInput, type WorkspaceId } from "@kvitbit/domain/contract";
import { idempotencyHeaders, ifMatchHeaders, inWorkspace } from "@kvitbit/ui-port/api";
import { formatBankAccount } from "@kvitbit/ui-port/format";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { Plus, Trash2 } from "lucide-react-native";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi, useRemote } from "../../runtime/api-runtime";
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
import { forkFeatureEffect } from "../ui-effect";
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

const emptyDraft = (): BankAccountDraft => ({
  name: "",
  iban: "",
  bic: "",
  currency: "CZK",
  isDefault: false,
});

/** Settings -> Bank accounts (flow 10.3): CRUD, default per currency, replacement on removal. */
export function BankAccountsSection() {
  const { workspace } = useWorkspace();
  const api = useApi();
  const i18n = useI18n();
  const overlay = useOverlay();

  const editable = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const remote = useRemote(
    useCallback(
      (client: OnlineClient) =>
        client.workspace.listBankAccounts({ params: inWorkspace(workspace.id) }),
      [workspace.id],
    ),
  );

  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);

  const feedback = { i18n, overlay, reload: remote.reload, setErrorState };
  const editor = useBankAccountEditor(api, workspace.id, editable, feedback);
  const removal = useBankAccountRemoval(api, workspace.id, editable, feedback);

  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<ListSkeleton rows={3} showLeading={false} />}
    >
      {(rawAccounts) => (
        <BankAccountsBody
          accounts={Arr.filterMap(rawAccounts, parseBankAccountView)}
          editable={editable}
          editor={editor}
          removal={removal}
          errorState={errorState}
        />
      )}
    </RemoteView>
  );
}

function BankAccountsBody({
  accounts,
  editable,
  editor,
  removal,
  errorState,
}: {
  accounts: readonly BankAccountData[];
  editable: boolean;
  editor: ReturnType<typeof useBankAccountEditor>;
  removal: ReturnType<typeof useBankAccountRemoval>;
  errorState: FormErrorState;
}) {
  const { t } = useI18n();
  const { replacementTarget } = removal;
  const { draft } = editor;
  return (
    <View className="gap-4">
      {!editable && <Banner text={t("settings.readOnly")} tone="info" />}
      {errorState.banner !== null && <Banner text={errorState.banner} tone="error" />}
      {replacementTarget !== null && (
        <ReplacementCard accounts={accounts} target={replacementTarget} removal={removal} />
      )}
      <BankAccountList accounts={accounts} editable={editable} editor={editor} removal={removal} />
      {editable && draft !== null && (
        <BankAccountForm draft={draft} editor={editor} errorState={errorState} />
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

function useBankAccountEditor(
  api: ApiRunner,
  workspaceId: WorkspaceId,
  editable: boolean,
  { i18n, overlay, reload, setErrorState }: BankAccountFeedback,
) {
  const { t } = i18n;
  const { state: session } = useSession();
  const [draft, setDraft] = useState<BankAccountDraft | null>(null);
  const [saving, setSaving] = useState(false);

  const openCreate = () => {
    setDraft(emptyDraft());
    setErrorState(noFormError);
  };

  const openEdit = (account: BankAccountData) => {
    setDraft({
      editing: { id: account.id, revision: account.revision },
      name: account.name ?? "",
      iban: account.iban,
      bic: account.bic ?? "",
      currency: account.currency,
      isDefault: account.isDefault,
    });
    setErrorState(noFormError);
  };

  const handleSave = Effect.fn("bank-accounts-section.handleSave")(function* () {
    if (!editable || draft === null || session.status !== "signed-in" || saving === true) return;
    const owner = requestOwner([api.origin, session.user.id, workspaceId]);
    if (owner === null) return;
    setSaving(true);
    setErrorState(noFormError);
    const result = yield* saveBankAccount(api, workspaceId, owner, draft);
    setSaving(false);
    if (result._tag === "Ok") {
      setDraft(null);
      reload();
      overlay.toast(t("common.toast.saved"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  const handleMakeDefault = Effect.fn("bank-accounts-section.handleMakeDefault")(function* (
    account: BankAccountData,
  ) {
    if (!editable) return;
    setErrorState(noFormError);
    const payload = BankAccountInput.make({
      name: account.name,
      iban: account.iban,
      bic: account.bic,
      currency: account.currency,
      isDefault: true,
    });
    const result = yield* updateBankAccount(
      api,
      workspaceId,
      account.id,
      account.revision,
      payload,
    );
    if (result._tag === "Ok") {
      reload();
      overlay.toast(t("common.toast.saved"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  const close = () => {
    setDraft(null);
    setErrorState(noFormError);
  };
  return { draft, setDraft, saving, openCreate, openEdit, handleSave, handleMakeDefault, close };
}

function saveBankAccount(
  api: ApiRunner,
  workspaceId: WorkspaceId,
  owner: string,
  draft: BankAccountDraft,
) {
  const payload = BankAccountInput.make({
    name: Str.trim(draft.name) || null,
    iban: Str.toUpperCase(Str.replace(/\s+/g, "")(draft.iban)),
    bic: Str.toUpperCase(Str.trim(draft.bic)) || null,
    currency: Str.toUpperCase(Str.trim(draft.currency)),
    isDefault: draft.isDefault,
  });

  if (draft.editing !== undefined) {
    return updateBankAccount(api, workspaceId, draft.editing.id, draft.editing.revision, payload);
  }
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
  { i18n, overlay, reload, setErrorState }: BankAccountFeedback,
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

function BankAccountList({ accounts, editable, editor, removal }: BankAccountListProps) {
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
  editor,
  removal,
}: Omit<BankAccountListProps, "accounts"> & {
  readonly account: BankAccountData;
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
      {account.isDefault && (
        <Badge
          label={t("settings.bankAccounts.default", {
            currency: account.currency,
          })}
          tone="success"
        />
      )}
      {editable && (
        <View className="flex-row flex-wrap items-center gap-2">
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
        </View>
      )}
    </Card>
  );
}

function BankAccountForm({
  draft,
  editor,
  errorState,
}: {
  readonly draft: BankAccountDraft;
  readonly editor: ReturnType<typeof useBankAccountEditor>;
  readonly errorState: FormErrorState;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const { setDraft, saving, handleSave, close } = editor;
  return (
    <Section
      title={draft.editing === undefined ? t("settings.bankAccounts.add") : t("common.action.edit")}
    >
      <Card>
        <TextField
          label={t("settings.bankAccounts.label")}
          value={draft.name}
          error={fieldErrorText(errorState, ["name"], i18n)}
          onChangeText={(name) => setDraft({ ...draft, name })}
        />
        <TextField
          label={t("common.field.iban")}
          value={draft.iban}
          autoCapitalize="characters"
          error={fieldErrorText(errorState, ["iban"], i18n)}
          onChangeText={(iban) => setDraft({ ...draft, iban })}
        />
        <TextField
          label={t("common.field.bic")}
          value={draft.bic}
          autoCapitalize="characters"
          error={fieldErrorText(errorState, ["bic"], i18n)}
          onChangeText={(bic) => setDraft({ ...draft, bic })}
        />
        <CurrencySelect
          label={t("common.field.currency")}
          value={draft.currency}
          onChange={(currency) => setDraft({ ...draft, currency })}
        />
        <SwitchRow
          label={t("settings.bankAccounts.makeDefault", {
            currency: draft.currency || "CZK",
          })}
          value={draft.isDefault}
          onChange={(isDefault) => setDraft({ ...draft, isDefault })}
        />
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            testID="bank-account-save"
            kind="filled"
            label={t("common.action.save")}
            busy={saving}
            disabled={Str.trim(draft.iban) === ""}
            onPress={() => forkFeatureEffect(handleSave())}
          />
          <Button kind="text" label={t("common.action.cancel")} onPress={close} />
        </View>
      </Card>
    </Section>
  );
}
