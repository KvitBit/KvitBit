import type { ContactId, WorkspaceSummary } from "@kvitbit/domain/contract";
import { inWorkspace, type UiError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import { useRef, useState } from "react";
import { View } from "react-native";
import type { LocalCopy } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi } from "../../runtime/api-runtime";
import { Banner, Button } from "../../ui";
import { canWriteWorkspace } from "../dashboard/model";
import { forkFeatureEffect } from "../ui-effect";
import { ProviderError } from "./address-book-browser";

type RefreshStatus = "updated" | "not_modified" | "missing";

const copy = {
  updated: {
    en: "Contact updated from its address book.",
    cs: "Kontakt byl aktualizován z adresáře.",
    pl: "Kontakt zaktualizowano na podstawie książki adresowej.",
    sk: "Kontakt bol aktualizovaný z adresára.",
    uk: "Контакт оновлено з адресної книги.",
    vi: "Đã cập nhật liên hệ từ sổ địa chỉ.",
  },
  not_modified: {
    en: "The address book contact is unchanged.",
    cs: "Kontakt v adresáři se nezměnil.",
    pl: "Kontakt w książce adresowej się nie zmienił.",
    sk: "Kontakt v adresári sa nezmenil.",
    uk: "Контакт в адресній книзі не змінився.",
    vi: "Liên hệ trong sổ địa chỉ không thay đổi.",
  },
  missing: {
    en: "The contact is missing from its address book.",
    cs: "Kontakt v adresáři chybí.",
    pl: "W książce adresowej brakuje tego kontaktu.",
    sk: "Kontakt v adresári chýba.",
    uk: "Контакту немає в адресній книзі.",
    vi: "Không tìm thấy liên hệ trong sổ địa chỉ.",
  },
} satisfies Readonly<Record<string, LocalCopy>>;

export function RefreshSourceContact({
  workspace,
  contactId,
  onRefreshed,
}: {
  readonly workspace: WorkspaceSummary;
  readonly contactId: ContactId;
  readonly onRefreshed: () => void;
}) {
  const { local } = useI18n();
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const [status, setStatus] = useState<RefreshStatus | null>(null);
  const active = useRef<boolean>(false);

  const refresh = () => {
    if (active.current || !canWriteWorkspace(workspace)) return;
    active.current = true;
    setBusy(true);
    setError(null);
    setStatus(null);
    forkFeatureEffect(
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          api.run((client) =>
            client.addressBooks.refresh({
              params: inWorkspace(workspace.id, { contactId }),
            }),
          ),
        );
        active.current = false;
        setBusy(false);
        if (result._tag === "Err") {
          setError(result.error);
          return;
        }
        setStatus(result.value.outcome);
        onRefreshed();
      }),
    );
  };

  if (!canWriteWorkspace(workspace)) return null;
  return (
    <View className="gap-2">
      <Button
        kind="outlined"
        label={local({
          en: "Refresh from address book",
          cs: "Aktualizovat z adresáře",
          pl: "Odśwież z książki adresowej",
          sk: "Aktualizovať z adresára",
          uk: "Оновити з адресної книги",
          vi: "Làm mới từ sổ địa chỉ",
        })}
        onPress={refresh}
        busy={busy}
      />
      {error !== null && <ProviderError error={error} retry={refresh} />}
      {status !== null && (
        <Banner tone={status === "missing" ? "warning" : "info"} text={local(copy[status])} />
      )}
    </View>
  );
}
