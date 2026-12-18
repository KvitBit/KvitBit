import type { VatTreatment, WorkspaceSummary } from "@kvitbit/domain/contract";
import { type FieldIssue, issuesAt, partitionIssues, Remote } from "@kvitbit/ui-port/api";
import { formatMoney } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { AutosaveInput } from "@kvitbit/ui-port/view-models";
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
import { canWriteWorkspace } from "../dashboard/model";
import { requestOwner } from "../request-owner";
import { AutosaveStatus } from "../shared/autosave-status";
import { PendingRecordRow } from "../shared/pending-records";
import type { UseAutosaveResult } from "../shared/use-autosave";
import {
  type PriceListFormErrorCode,
  type PriceListFormState,
  type PriceListItemRecord,
  pendingPriceListForm,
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
  local: ReturnType<typeof useI18n>["local"],
  code: PriceListFormErrorCode | undefined,
): string | null => {
  if (code === undefined) return null;
  switch (code) {
    case "name_required":
      return local({
        cs: "Zadejte název položky.",
        en: "Enter an item name.",
        pl: "Wpisz nazwę pozycji.",
        sk: "Zadajte názov položky.",
        uk: "Введіть назву позиції.",
        vi: "Nhập tên mục.",
      });
    case "price_invalid":
      return local({
        cs: "Zadejte platnou cenu (např. 1500 nebo 49.90).",
        en: "Enter a valid unit price (e.g. 1500 or 49.90).",
        pl: "Wpisz prawidłową cenę jednostkową (np. 1500 lub 49.90).",
        sk: "Zadajte platnú cenu za jednotku (napr. 1500 alebo 49.90).",
        uk: "Введіть коректну ціну за одиницю (наприклад, 1500 або 49.90).",
        vi: "Nhập đơn giá hợp lệ (ví dụ: 1500 hoặc 49.90).",
      });
    case "currency_invalid":
      return local({
        cs: "Vyberte platnou měnu.",
        en: "Select a valid currency.",
        pl: "Wybierz prawidłową walutę.",
        sk: "Vyberte platnú menu.",
        uk: "Виберіть коректну валюту.",
        vi: "Chọn loại tiền tệ hợp lệ.",
      });
  }
};

function PriceListEditor(props: PriceListEditorProps) {
  const { t, text, local } = useI18n();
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
    const localMsg = clientErrorMessage(local, props.clientErrors[Arr.join(path, ".")]);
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
  readonly visibleItems: ReadonlyArray<PriceListItemRecord>;
  readonly onRetry: () => void;
  readonly editor: PriceListEditorProps | null;
  readonly onStartCreate: () => void;
  readonly onStartEdit: (item: PriceListItemRecord) => void;
  readonly onArchive: (item: PriceListItemRecord) => void;
  readonly onClearFilters: () => void;
}

function PriceListRow({
  item,
  writable,
  ...props
}: {
  readonly item: PriceListItemRecord;
  readonly writable: boolean;
  readonly onStartEdit: PriceListContentProps["onStartEdit"];
  readonly onArchive: PriceListContentProps["onArchive"];
}) {
  const { t, locale } = useI18n();
  const editable = writable && !item.archived;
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
        {...(editable ? { onPress: () => props.onStartEdit(item) } : {})}
      />
      {editable && (
        <View className="flex-row justify-end gap-1 px-1">
          <Button
            kind="text"
            icon={Pencil}
            label={t("common.action.edit")}
            onPress={() => props.onStartEdit(item)}
          />
          <Button
            kind="text"
            icon={Archive}
            label={t("common.action.archive")}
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
          props.visibleItems.length === 0 ? (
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
              {Arr.map(props.visibleItems, (item) => (
                <PriceListRow
                  key={item.id}
                  item={item}
                  writable={writable}
                  onStartEdit={props.onStartEdit}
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

  const {
    pending,
    openForm,
    itemsRemote,
    visibleItems,
    draft,
    autosave,
    handleSave,
    handleArchive,
    handleReload,
  } = usePriceList({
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
      {Arr.map(pending, (record) => {
        const form = pendingPriceListForm(record);
        return (
          <PendingRecordRow
            key={record.head.id}
            record={record}
            title={
              form === null
                ? t("priceList.new")
                : `${form.name} · ${form.unitPrice} ${form.currency}`
            }
            onOpen={writable && form !== null ? () => openForm(form) : undefined}
          />
        );
      })}
      <PriceListContent
        workspace={workspace}
        searchText={searchText}
        onChangeSearchText={setSearchText}
        includeArchived={includeArchived}
        onChangeIncludeArchived={setIncludeArchived}
        itemsRemote={itemsRemote.state}
        visibleItems={visibleItems}
        onRetry={itemsRemote.reload}
        editor={priceListEditorProps(draft, autosave, handleSave, handleReload)}
        onStartCreate={openCreate}
        onStartEdit={openEdit}
        onArchive={handleArchive}
        onClearFilters={() => {
          setSearchText("");
          setIncludeArchived(false);
        }}
      />
    </Screen>
  );
}
