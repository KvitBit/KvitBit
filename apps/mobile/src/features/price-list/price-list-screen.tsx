import type { VatTreatment, WorkspaceSummary } from "@kvitbit/domain/contract";
import { type FieldIssue, issuesAt, partitionIssues, Remote } from "@kvitbit/ui-port/api";
import { formatMoney } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { AutosaveInput } from "@kvitbit/ui-port/view-models";
import { canWriteWorkspace } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import Archive from "lucide-react-native/icons/archive";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Tag from "lucide-react-native/icons/tag";
import X from "lucide-react-native/icons/x";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi } from "../../runtime/api-runtime";
import { useSession } from "../../session/session-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  type Choice,
  CurrencySelect,
  EmptyState,
  IconButton,
  ListRow,
  ListSkeleton,
  RemoteView,
  Screen,
  SegmentedChoice,
  SplitRow,
  SwitchRow,
  Text,
  TextField,
  useWindowSizeClass,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { AutosaveStatus } from "../shared/autosave-status";
import { requestOwner } from "../shared/request-owner";
import { SyncGlyph } from "../shared/sync-glyph";
import type { UseAutosaveResult } from "../shared/use-autosave";
import {
  type PriceListFormErrorCode,
  type PriceListFormState,
  type PriceListItemRecord,
  type PriceListRowModel,
  VAT_TREATMENTS,
} from "./model";
import { usePriceList } from "./use-price-list";

const DEFAULT_VAT = "__default__";

interface PriceListEditorProps {
  readonly form: PriceListFormState;
  readonly onChangeForm: (
    updater: (prev: PriceListFormState) => PriceListFormState,
    input?: AutosaveInput,
  ) => void;
  readonly onBlur: () => void;
  readonly autosave: UseAutosaveResult;
  readonly clientErrors: Readonly<Partial<Record<string, PriceListFormErrorCode>>>;
  readonly serverIssues: ReadonlyArray<FieldIssue>;
  readonly bannerError: string | null;
  readonly staleRevision: boolean;
  readonly onReload: () => void;
  readonly onSave: () => void;
  readonly onClose: () => void;
  readonly saving: boolean;
}

const clientErrorMessage = (
  t: ReturnType<typeof useI18n>["t"],
  code: PriceListFormErrorCode | undefined,
): string | null => {
  if (code === undefined) return null;
  switch (code) {
    case "name_required":
      return t("mobile.priceList.enterAnItemName");
    case "price_invalid":
      return t("mobile.priceList.enterAValidUnitPrice");
    case "currency_invalid":
      return t("mobile.priceList.selectAValidCurrency");
  }
};

function PriceListEditor(props: PriceListEditorProps) {
  const { t, text } = useI18n();
  const { form, onChangeForm } = props;

  const ownedPaths = useMemo(
    () => new Set(["name", "description", "unit", "unitPrice", "currency", "vat"]),
    [],
  );
  const partitioned = useMemo(
    () =>
      partitionIssues(props.serverIssues, (path) =>
        ownedPaths.has(Arr.join(Arr.map(path, String), ".")),
      ),
    [props.serverIssues, ownedPaths],
  );

  const fieldError = (path: ReadonlyArray<string>): string | null => {
    const localMsg = clientErrorMessage(t, props.clientErrors[Arr.join(path, ".")]);
    if (localMsg !== null) return localMsg;
    const server = issuesAt(props.serverIssues, path)[0];
    return server !== undefined ? text(server.text) : null;
  };

  const vatChoices: ReadonlyArray<Choice<VatTreatment | typeof DEFAULT_VAT>> = useMemo(
    () => [
      { value: DEFAULT_VAT, label: t("contacts.override.workspaceDefault") },
      ...Arr.map(VAT_TREATMENTS, (vat) => ({
        value: vat,
        label: t(enumKey({ name: "vatTreatment", value: vat })),
      })),
    ],
    [t],
  );

  const isEditing = form.editingId !== null;

  return (
    <Card>
      <View className="flex-row items-center justify-between gap-2">
        <Text variant="titleMedium">
          {!isEditing ? t("priceList.new") : `${t("common.action.edit")}: ${form.name}`}
        </Text>
        <IconButton icon={X} label={t("common.action.close")} onPress={props.onClose} />
      </View>

      {isEditing && (
        <AutosaveStatus
          state={props.autosave.state}
          onRetry={props.autosave.retry}
          onReload={props.onReload}
        />
      )}

      {props.staleRevision && (
        <Banner
          tone="warning"
          text={t("error.conflict.revision_changed")}
          action={{ label: t("common.action.reload"), onPress: props.onReload }}
        />
      )}

      {props.bannerError !== null && !props.staleRevision && (
        <Banner tone="error" text={props.bannerError} />
      )}

      {partitioned.summary.length > 0 && (
        <Banner
          tone="error"
          text={Arr.join(
            Arr.map(partitioned.summary, (i) => text(i.text)),
            " ",
          )}
        />
      )}

      <TextField
        label={t("priceList.column.name")}
        value={form.name}
        onChangeText={(name) => onChangeForm((prev) => ({ ...prev, name }), "text")}
        onBlur={props.onBlur}
        error={fieldError(["name"])}
        testID="price-list-name-input"
      />

      <TextField
        label={t("common.field.description")}
        value={form.description}
        onChangeText={(description) => onChangeForm((prev) => ({ ...prev, description }), "text")}
        onBlur={props.onBlur}
        multiline
      />

      <TextField
        label={t("priceList.column.unit")}
        value={form.unit}
        onChangeText={(unit) => onChangeForm((prev) => ({ ...prev, unit }), "text")}
        onBlur={props.onBlur}
        placeholder={`${t("common.unit.hour")}, ${t("common.unit.piece")}, ${t("common.unit.day")}`}
      />

      <TextField
        label={t("common.field.unitPrice")}
        value={form.unitPrice}
        onChangeText={(unitPrice) => onChangeForm((prev) => ({ ...prev, unitPrice }), "text")}
        onBlur={props.onBlur}
        keyboardType="decimal-pad"
        placeholder="1500"
        error={fieldError(["unitPrice"])}
        testID="price-list-price-input"
      />

      <CurrencySelect
        label={t("common.field.currency")}
        value={form.currency}
        onChange={(currency) => onChangeForm((prev) => ({ ...prev, currency }), "discrete")}
      />

      <SegmentedChoice
        label={t("priceList.column.vat")}
        value={form.vat ?? DEFAULT_VAT}
        choices={vatChoices}
        onChange={(val) =>
          onChangeForm(
            (prev) => ({
              ...prev,
              vat: val === DEFAULT_VAT ? null : val,
            }),
            "discrete",
          )
        }
      />

      {!isEditing && (
        <View className="mt-1 flex-row flex-wrap gap-2">
          <Button
            label={t("common.action.add")}
            busy={props.saving}
            onPress={props.onSave}
            testID="price-list-add-button"
          />
        </View>
      )}
    </Card>
  );
}

export interface PriceListContentProps {
  readonly workspace: WorkspaceSummary;
  readonly searchText: string;
  readonly onChangeSearchText: (text: string) => void;
  readonly includeArchived: boolean;
  readonly onChangeIncludeArchived: (value: boolean) => void;
  readonly itemsRemote: Remote<ReadonlyArray<PriceListItemRecord>>;
  readonly rows: ReadonlyArray<PriceListRowModel>;
  readonly onRetry: () => void;
  readonly editor: PriceListEditorProps | null;
  readonly onStartCreate: () => void;
  readonly onStartEdit: (item: PriceListItemRecord) => void;
  readonly onContinuePending: (form: PriceListFormState) => void;
  readonly onArchive: (item: PriceListItemRecord) => void;
  readonly onClearFilters: () => void;
}

function PriceListRow({
  row,
  writable,
  ...props
}: {
  readonly row: PriceListRowModel;
  readonly writable: boolean;
  readonly onStartEdit: PriceListContentProps["onStartEdit"];
  readonly onContinuePending: PriceListContentProps["onContinuePending"];
  readonly onArchive: PriceListContentProps["onArchive"];
}) {
  const { t, locale } = useI18n();
  const { item, pendingForm } = row;
  const editable = writable && !item.archived;
  // A queued intent keeps its input: editing continues its chain, archive waits for the server.
  // An ordinary online send stays enabled, so a save never flickers the button (ADR-0018 L1).
  const waiting = pendingForm !== null && row.sync !== "sending";
  const startEdit = () =>
    pendingForm === null ? props.onStartEdit(item) : props.onContinuePending(pendingForm);
  const vatLabel =
    item.vat !== null
      ? t(enumKey({ name: "vatTreatment", value: item.vat }))
      : t("contacts.override.workspaceDefault");
  const subtitleParts = Arr.filter(
    [item.description, vatLabel],
    (p): p is string => p !== null && p !== "",
  );
  const priceText = formatMoney(locale, {
    amount: item.unitPrice,
    currency: item.currency,
  });
  return (
    <View className="gap-0">
      <ListRow
        testID={`price-list-row-${item.id}`}
        leading={Tag}
        title={item.name}
        subtitle={Arr.join(subtitleParts, " · ")}
        trailing={priceText}
        {...(item.unit !== null ? { trailingSub: `/ ${item.unit}` } : {})}
        badge={
          item.archived ? <Badge tone="draft" label={t("common.action.archive")} /> : undefined
        }
        action={<SyncGlyph state={row.sync} testID={`price-list-sync-${row.id}`} />}
        {...(editable ? { onPress: startEdit } : {})}
      />
      {editable && (
        <View className="flex-row justify-end gap-1 px-1">
          <Button kind="text" icon={Pencil} label={t("common.action.edit")} onPress={startEdit} />
          <Button
            kind="text"
            icon={Archive}
            label={t("common.action.archive")}
            disabled={waiting}
            onPress={() => props.onArchive(item)}
          />
        </View>
      )}
    </View>
  );
}

export function PriceListContent(props: PriceListContentProps) {
  const { t } = useI18n();
  const { isWide } = useWindowSizeClass();
  const writable = canWriteWorkspace(props.workspace);
  const hasFilters = Str.trim(props.searchText) !== "" || props.includeArchived;

  const catalog = (
    <View className="gap-4">
      <TextField
        label={t("common.field.search")}
        placeholder={t("priceList.search")}
        value={props.searchText}
        onChangeText={props.onChangeSearchText}
        returnKeyType="search"
        trailing={
          props.searchText !== "" ? (
            <IconButton
              icon={X}
              label={t("common.action.clear")}
              onPress={() => props.onChangeSearchText("")}
            />
          ) : undefined
        }
      />

      <SwitchRow
        label={t("priceList.showArchived")}
        value={props.includeArchived}
        onChange={props.onChangeIncludeArchived}
      />

      <RemoteView
        state={props.itemsRemote}
        onRetry={props.onRetry}
        loading={<ListSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {() =>
          props.rows.length === 0 ? (
            <Card>
              {hasFilters ? (
                <EmptyState
                  title={t("common.state.noMatches")}
                  body={t("common.state.noMatchesHint")}
                  action={{ label: t("common.action.clearFilters"), onPress: props.onClearFilters }}
                />
              ) : (
                <EmptyState
                  title={t("priceList.empty.title")}
                  {...(writable
                    ? { action: { label: t("priceList.empty.cta"), onPress: props.onStartCreate } }
                    : {})}
                />
              )}
            </Card>
          ) : (
            <Card density="list">
              {Arr.map(props.rows, (row) => (
                <PriceListRow
                  key={row.id}
                  row={row}
                  writable={writable}
                  onStartEdit={props.onStartEdit}
                  onContinuePending={props.onContinuePending}
                  onArchive={props.onArchive}
                />
              ))}
            </Card>
          )
        }
      </RemoteView>
    </View>
  );

  return (
    <View className="gap-4">
      {props.editor !== null && isWide ? (
        <SplitRow
          leftSpan={5}
          rightSpan={3}
          left={catalog}
          right={<PriceListEditor {...props.editor} />}
        />
      ) : (
        <>
          {props.editor !== null && <PriceListEditor {...props.editor} />}
          {catalog}
        </>
      )}
    </View>
  );
}

const priceListEditorProps = (
  draft: ReturnType<typeof usePriceList>["draft"],
  autosave: UseAutosaveResult,
  handleSave: PriceListEditorProps["onSave"],
  handleReload: PriceListEditorProps["onReload"],
): PriceListEditorProps | null => {
  const {
    form,
    handleChangeForm,
    clientErrors,
    serverIssues,
    bannerError,
    staleRevision,
    closeEditor,
    saving,
  } = draft;
  if (form === null) return null;
  return {
    form,
    onChangeForm: handleChangeForm,
    onBlur: autosave.flush,
    autosave,
    clientErrors,
    serverIssues,
    bannerError,
    staleRevision,
    onReload: handleReload,
    onSave: handleSave,
    onClose: closeEditor,
    saving,
  };
};

export function PriceListScreen() {
  const { workspace } = useWorkspace();
  const api = useApi();
  const session = useSession();
  const { t } = useI18n();
  const writable = canWriteWorkspace(workspace);
  const owner =
    session.state.status === "signed-in"
      ? requestOwner([api.origin, session.state.user.id, workspace.id])
      : null;

  const [searchText, setSearchText] = useState("");
  const [includeArchived, setIncludeArchived] = useState<boolean>(false);

  const { openForm, itemsRemote, rows, draft, autosave, handleSave, handleArchive, handleReload } =
    usePriceList({
      api,
      workspaceId: workspace.id,
      owner,
      writable,
      searchText,
      includeArchived,
    });
  const { openCreate, openEdit } = draft;

  return (
    <Screen
      title={t("priceList.title")}
      back="compact-only"
      onRefresh={itemsRemote.reload}
      refreshing={Remote.isBusy(itemsRemote.state)}
      actions={
        writable ? (
          <IconButton icon={Plus} label={t("priceList.new")} onPress={openCreate} />
        ) : undefined
      }
    >
      <PriceListContent
        workspace={workspace}
        searchText={searchText}
        onChangeSearchText={setSearchText}
        includeArchived={includeArchived}
        onChangeIncludeArchived={setIncludeArchived}
        itemsRemote={itemsRemote.state}
        rows={rows}
        onRetry={itemsRemote.reload}
        editor={priceListEditorProps(draft, autosave, handleSave, handleReload)}
        onStartCreate={openCreate}
        onStartEdit={openEdit}
        onContinuePending={openForm}
        onArchive={handleArchive}
        onClearFilters={() => {
          setSearchText("");
          setIncludeArchived(false);
        }}
      />
    </Screen>
  );
}
