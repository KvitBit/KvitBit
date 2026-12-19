import type { AddressBookView } from "@kvitbit/api-contract";
import type { UiError } from "@kvitbit/ui-port/api";
import type { Autosave, AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, Card, Text, TextField } from "../../ui";
import { chipVariants, cn } from "../../ui/styles";
import { AutosaveStatus } from "../shared/autosave-status";
import {
  addressBookDraftChanged,
  addressBookPayload,
  emptyAddressBookDraft,
} from "./address-book-draft";

export function AddressBookForm(props: {
  readonly book: AddressBookView | null;
  readonly reloading?: boolean;
  readonly busy: "save" | "remove" | null;
  readonly onSave: (payload: NonNullable<ReturnType<typeof addressBookPayload>>) => void;
  readonly onAutosaveChange?:
    | ((payload: ReturnType<typeof addressBookPayload>, input: AutosaveInput) => void)
    | undefined;
  readonly autosave?:
    | {
        readonly state: Autosave<UiError>;
        readonly onRetry: () => void;
        readonly onReload?: (() => void) | undefined;
      }
    | undefined;
  readonly onRemove: () => void;
  readonly removable: boolean;
  readonly onDirty: (dirty: boolean) => void;
}) {
  const { book, busy, onDirty, onAutosaveChange } = props;
  const { t } = useI18n();
  const [draft, setDraft] = useAddressBookDraft(book, onDirty);
  const payload = addressBookPayload(draft);
  const disabled = props.reloading === true || busy !== null;

  const updateDraft = (
    updater: (current: typeof draft) => typeof draft,
    input: AutosaveInput = "text",
  ) => {
    const next = updater(draft);
    setDraft(next);
    if (book !== null && onAutosaveChange !== undefined) {
      onAutosaveChange(addressBookPayload(next), input);
    }
  };

  const credentialsHint =
    book?.hasCredentials === true ? t("mobile.settings.ifYouChangeTheUrl") : undefined;

  return (
    <Card>
      <View className="gap-3">
        <TextField
          label={t("mobile.settings.name")}
          value={draft.name}
          disabled={disabled}
          onChangeText={(name) => updateDraft((current) => ({ ...current, name }))}
        />
        <AddressBookKindChoice
          kind={draft.kind}
          disabled={disabled}
          onChange={(kind) => updateDraft((current) => ({ ...current, kind }), "discrete")}
        />
        <TextField
          label="HTTPS URL"
          value={draft.url}
          disabled={disabled}
          keyboardType="url"
          autoCapitalize="none"
          onChangeText={(url) => updateDraft((current) => ({ ...current, url }))}
        />
        <TextField
          label={t("mobile.settings.usernameOptional")}
          value={draft.username}
          {...(credentialsHint === undefined ? {} : { supporting: credentialsHint })}
          disabled={disabled || draft.clearCredentials}
          autoCapitalize="none"
          onChangeText={(username) => updateDraft((current) => ({ ...current, username }))}
        />
        <TextField
          label={t("mobile.settings.password")}
          value={draft.password}
          disabled={disabled || draft.clearCredentials}
          secureTextEntry
          onChangeText={(password) => updateDraft((current) => ({ ...current, password }))}
        />
        {book?.hasCredentials === true && (
          <Button
            kind="outlined"
            disabled={disabled}
            label={
              draft.clearCredentials
                ? t("mobile.settings.keepSavedCredentials")
                : t("mobile.settings.clearSavedCredentials")
            }
            onPress={() =>
              updateDraft(
                (current) => ({ ...current, clearCredentials: !current.clearCredentials }),
                "discrete",
              )
            }
          />
        )}
        <AddressBookFormFooter
          book={book}
          busy={busy}
          disabled={disabled}
          payload={payload}
          removable={props.removable}
          autosave={props.autosave}
          onSave={props.onSave}
          onRemove={props.onRemove}
        />
      </View>
    </Card>
  );
}

function AddressBookFormFooter(props: {
  readonly book: AddressBookView | null;
  readonly busy: "save" | "remove" | null;
  readonly disabled: boolean;
  readonly payload: ReturnType<typeof addressBookPayload>;
  readonly removable: boolean;
  readonly autosave?:
    | {
        readonly state: Autosave<UiError>;
        readonly onRetry: () => void;
        readonly onReload?: (() => void) | undefined;
      }
    | undefined;
  readonly onSave: (payload: NonNullable<ReturnType<typeof addressBookPayload>>) => void;
  readonly onRemove: () => void;
}) {
  const { t } = useI18n();
  const { book, busy, disabled, payload } = props;
  let statusAction: ReactNode = null;
  if (book === null) {
    statusAction = (
      <Button
        label={t("common.action.add")}
        busy={busy === "save"}
        disabled={disabled || payload === undefined}
        onPress={() => {
          if (payload !== undefined) props.onSave(payload);
        }}
      />
    );
  } else if (props.autosave !== undefined) {
    statusAction = (
      <AutosaveStatus
        state={props.autosave.state}
        onRetry={props.autosave.onRetry}
        onReload={props.autosave.onReload}
      />
    );
  }
  return (
    <>
      {statusAction}
      {book !== null && props.removable && (
        <Button
          kind="danger"
          label={t("mobile.settings.removeAddressBook")}
          busy={busy === "remove"}
          disabled={disabled}
          onPress={props.onRemove}
        />
      )}
    </>
  );
}

function useAddressBookDraft(book: AddressBookView | null, onDirty: (dirty: boolean) => void) {
  const [draft, setDraft] = useState(() =>
    book === null
      ? emptyAddressBookDraft
      : {
          ...emptyAddressBookDraft,
          name: book.name,
          kind: book.kind,
          url: book.url,
        },
  );
  const initialDraft = useRef(draft);
  useEffect(() => {
    onDirty(addressBookDraftChanged({ initial: initialDraft.current, draft }));
    return () => onDirty(false);
  }, [draft, onDirty]);
  return [draft, setDraft] as const;
}

function AddressBookKindChoice({
  kind,
  disabled,
  onChange,
}: {
  readonly kind: AddressBookView["kind"];
  readonly disabled: boolean;
  readonly onChange: (kind: AddressBookView["kind"]) => void;
}) {
  const { t } = useI18n();
  return (
    <View className="gap-1">
      <Text variant="labelMedium">{t("mobile.settings.addressBookType")}</Text>
      <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-2">
        {Arr.map(addressBookKinds, (choice) => {
          const selected = choice.value === kind;
          return (
            <Pressable
              key={choice.value}
              accessibilityRole="radio"
              aria-checked={selected}
              accessibilityState={{ selected, disabled }}
              disabled={disabled}
              className={cn(chipVariants({ selected }), "min-h-12 min-w-12")}
              onPress={() => onChange(choice.value)}
            >
              <Text
                variant="labelLarge"
                color={selected ? "onSecondaryContainer" : "onSurfaceVariant"}
              >
                {choice.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const addressBookKinds: ReadonlyArray<{
  readonly value: AddressBookView["kind"];
  readonly label: string;
}> = [
  { value: "carddav", label: "CardDAV" },
  { value: "vcf_url", label: "VCF" },
];
