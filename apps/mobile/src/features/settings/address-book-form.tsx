import type { AddressBookView } from "@kvitbit/api-contract";
import { useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, Card, Text, TextField } from "../../ui";
import { addressBookPayload, emptyAddressBookDraft } from "./address-book-draft";

export function AddressBookForm(props: {
  readonly book: AddressBookView | null;
  readonly busy: "save" | "remove" | null;
  readonly onSave: (payload: NonNullable<ReturnType<typeof addressBookPayload>>) => void;
  readonly onRemove: () => void;
  readonly onCancel: () => void;
}) {
  const { book, busy } = props;
  const { local, t } = useI18n();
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
  const payload = addressBookPayload(draft);
  const disabled = busy !== null;

  const credentialsHint =
    book?.hasCredentials === true
      ? local({
          cs: "Při změně adresy nebo typu zadejte přihlašovací údaje znovu.",
          en: "If you change the URL or type, enter the credentials again.",
        })
      : undefined;

  return (
    <Card>
      <View className="gap-3">
        <TextField
          label={local({ cs: "Název", en: "Name" })}
          value={draft.name}
          disabled={disabled}
          onChangeText={(name) => setDraft((current) => ({ ...current, name }))}
        />
        <AddressBookKindChoice
          kind={draft.kind}
          disabled={disabled}
          onChange={(kind) => setDraft((current) => ({ ...current, kind }))}
        />
        <TextField
          label="HTTPS URL"
          value={draft.url}
          disabled={disabled}
          keyboardType="url"
          autoCapitalize="none"
          onChangeText={(url) => setDraft((current) => ({ ...current, url }))}
        />
        <TextField
          label={local({ cs: "Uživatelské jméno (volitelné)", en: "Username (optional)" })}
          value={draft.username}
          {...(credentialsHint === undefined ? {} : { supporting: credentialsHint })}
          disabled={disabled || draft.clearCredentials}
          autoCapitalize="none"
          onChangeText={(username) => setDraft((current) => ({ ...current, username }))}
        />
        <TextField
          label={local({ cs: "Heslo", en: "Password" })}
          value={draft.password}
          disabled={disabled || draft.clearCredentials}
          secureTextEntry
          onChangeText={(password) => setDraft((current) => ({ ...current, password }))}
        />
        {book?.hasCredentials === true ? (
          <Button
            kind="outlined"
            disabled={disabled}
            label={
              draft.clearCredentials
                ? local({ cs: "Zachovat uložené přihlašovací údaje", en: "Keep saved credentials" })
                : local({ cs: "Odebrat uložené přihlašovací údaje", en: "Clear saved credentials" })
            }
            onPress={() =>
              setDraft((current) => ({ ...current, clearCredentials: !current.clearCredentials }))
            }
          />
        ) : null}
        <Button
          label={t("common.action.save")}
          busy={busy === "save"}
          disabled={disabled || payload === undefined}
          onPress={() => {
            if (payload !== undefined) props.onSave(payload);
          }}
        />
        <Button
          kind="text"
          label={t("common.action.cancel")}
          disabled={disabled}
          onPress={props.onCancel}
        />
        {book === null ? null : (
          <Button
            kind="danger"
            label={local({ cs: "Odebrat adresář", en: "Remove address book" })}
            busy={busy === "remove"}
            disabled={disabled}
            onPress={props.onRemove}
          />
        )}
      </View>
    </Card>
  );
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
  const { local } = useI18n();
  return (
    <View className="gap-1">
      <Text variant="labelMedium">{local({ cs: "Typ adresáře", en: "Address book type" })}</Text>
      <View className="flex-row flex-wrap gap-2">
        <Button
          className="min-w-12"
          label="CardDAV"
          disabled={disabled}
          kind={kind === "carddav" ? "filled" : "outlined"}
          onPress={() => onChange("carddav")}
        />
        <Button
          className="min-w-12"
          label="VCF"
          disabled={disabled}
          kind={kind === "vcf_url" ? "filled" : "outlined"}
          onPress={() => onChange("vcf_url")}
        />
      </View>
    </View>
  );
}
