import { MoneyMath } from "@kvitbit/domain/contract";
import { formatMoney } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { useMemo, useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useTheme } from "../../theme/theme-provider";
import { Button, EmptyState, ListRow, Text, TextField } from "../../ui";
import { useKeyboardInset, withKeyboardBottomPadding } from "../../ui/keyboard";
import { FULL_WINDOW_MODAL, useInsetPadding } from "../../ui/safe-area";
import type { ContactOption, PriceListOption } from "./codecs";
import { applyContactDefaults, applyPriceListItem, type EditorDraft } from "./editor-model";
import type { EditorReferences } from "./editor-references";
import type { EditorControls, SetEditorDraft } from "./editor-state";

function PickerModal<T>(props: {
  readonly visible: boolean;
  readonly title: string;
  readonly searchPlaceholder: string;
  readonly items: ReadonlyArray<T>;
  readonly filter: (item: T, query: string) => boolean;
  readonly keyOf: (item: T) => string;
  readonly renderItem: (item: T, select: () => void, isLast: boolean) => React.ReactNode;
  readonly onSelect: (item: T) => void;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const theme = useTheme();
  const [query, setQuery] = useState("");
  const keyboardInset = useKeyboardInset();
  const padding = withKeyboardBottomPadding({
    padding: useInsetPadding({ base: 16 }),
    keyboardInset,
    base: 16,
  });
  const filtered = useMemo(() => {
    const q = Str.toLowerCase(Str.trim(query));
    return q === "" ? props.items : Arr.filter(props.items, (item) => props.filter(item, q));
  }, [props, query]);

  return (
    <Modal
      transparent
      visible={props.visible}
      animationType="fade"
      onRequestClose={props.onClose}
      {...FULL_WINDOW_MODAL}
    >
      <View
        className="flex-1 items-center justify-center"
        style={{ backgroundColor: `${theme.colors.scrim}66`, ...padding }}
      >
        <View
          className="max-h-[84%] w-full max-w-xl gap-3 bg-surface-container-high p-6"
          style={{ borderRadius: theme.shape.panel + 12 }}
        >
          <Text variant="headlineSmall">{props.title}</Text>
          <TextField
            label={t("common.action.search")}
            placeholder={props.searchPlaceholder}
            value={query}
            onChangeText={setQuery}
          />
          <ScrollView keyboardShouldPersistTaps="handled" className="max-h-90">
            {filtered.length === 0 ? (
              <EmptyState title={t("common.state.noMatches")} />
            ) : (
              Arr.map(filtered, (item, index) => (
                <View key={props.keyOf(item)}>
                  {props.renderItem(
                    item,
                    () => {
                      props.onSelect(item);
                      setQuery("");
                      props.onClose();
                    },
                    index === filtered.length - 1,
                  )}
                </View>
              ))
            )}
          </ScrollView>
          <View className="flex-row justify-end">
            <Button kind="text" label={t("common.action.close")} onPress={props.onClose} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function contactMatches(contact: ContactOption, query: string) {
  return (
    Str.includes(query)(Str.toLowerCase(contact.name)) ||
    Str.includes(query)(Str.toLowerCase(contact.ico ?? "")) ||
    Str.includes(query)(Str.toLowerCase(contact.dic ?? ""))
  );
}

export function EditorContactPicker({
  references: { contacts, bankAccounts, seriesList, workspaceDefaults },
  setDraft,
  controls: { contactPickerOpen, setContactPickerOpen },
}: {
  readonly references: Pick<
    EditorReferences,
    "contacts" | "bankAccounts" | "seriesList" | "workspaceDefaults"
  >;
  readonly setDraft: SetEditorDraft;
  readonly controls: Pick<EditorControls, "contactPickerOpen" | "setContactPickerOpen">;
}) {
  const { t } = useI18n();
  return (
    <PickerModal
      visible={contactPickerOpen}
      title={t("documents.editor.contact")}
      searchPlaceholder={t("documents.editor.contactSearch")}
      items={contacts}
      keyOf={(c) => c.id}
      filter={contactMatches}
      renderItem={(c, select, isLast) => (
        <ListRow
          title={c.name}
          divider={!isLast}
          subtitle={Arr.join(
            Arr.filter(
              [
                (c.ico ?? "") !== "" ? `IČO ${c.ico}` : null,
                (c.dic ?? "") !== "" ? `DIČ ${c.dic}` : null,
              ],
              (part): part is string => part !== null && part !== "",
            ),
            " · ",
          )}
          onPress={select}
        />
      )}
      onSelect={(contact) =>
        setDraft((prev) =>
          prev === null || prev.contactId === contact.id
            ? prev
            : applyContactDefaults(prev, contact, workspaceDefaults, bankAccounts, seriesList),
        )
      }
      onClose={() => setContactPickerOpen(false)}
    />
  );
}

function priceMatches(item: PriceListOption, query: string) {
  return (
    Str.includes(query)(Str.toLowerCase(item.name)) ||
    Str.includes(query)(Str.toLowerCase(item.description ?? ""))
  );
}

export function EditorPricePicker({
  draft,
  setDraft,
  references: { priceList, workspaceDefaults },
  controls: { pricePickerLineKey, setPriceMismatchWarning, setPricePickerLineKey },
}: {
  readonly draft: EditorDraft;
  readonly setDraft: SetEditorDraft;
  readonly references: Pick<EditorReferences, "priceList" | "workspaceDefaults">;
  readonly controls: Pick<
    EditorControls,
    "pricePickerLineKey" | "setPriceMismatchWarning" | "setPricePickerLineKey"
  >;
}) {
  const { t, locale } = useI18n();
  return (
    <PickerModal
      visible={pricePickerLineKey !== null}
      title={t("documents.editor.line.fromPriceList")}
      searchPlaceholder={t("common.action.search")}
      items={priceList}
      keyOf={(item) => item.id}
      filter={priceMatches}
      renderItem={(item, select, isLast) => (
        <ListRow
          title={item.name}
          divider={!isLast}
          {...(item.description !== null ? { subtitle: item.description } : {})}
          trailing={formatMoney(locale, MoneyMath.make(item.unitPrice, item.currency))}
          onPress={select}
        />
      )}
      onSelect={(item) => {
        if (pricePickerLineKey === null) return;
        const applied = applyPriceListItem(
          draft,
          pricePickerLineKey,
          item,
          workspaceDefaults.taxRegime,
        );
        setDraft(applied.draft);
        setPriceMismatchWarning(
          applied.currencyMismatch !== null
            ? t("documents.editor.warning.price_list_currency_differs", {
                currency: applied.currencyMismatch,
              })
            : null,
        );
      }}
      onClose={() => setPricePickerLineKey(null)}
    />
  );
}
