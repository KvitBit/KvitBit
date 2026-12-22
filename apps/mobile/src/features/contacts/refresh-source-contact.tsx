import type { ContactId, WorkspaceSummary } from "@kvitbit/domain/contract";
import { inWorkspace, type UiError } from "@kvitbit/ui-port/api";
import { canWriteWorkspace } from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi } from "../../runtime/api-runtime";
import { Banner, Button } from "../../ui";
import { forkFeatureEffect } from "../shared/ui-effect";
import { ProviderError } from "./address-book-browser";

type RefreshStatus = "updated" | "not_modified" | "missing";

const copy = {
  updated: "mobile.contacts.refreshUpdated",
  not_modified: "mobile.contacts.refreshNotModified",
  missing: "mobile.contacts.refreshMissing",
} as const satisfies Readonly<Record<RefreshStatus, string>>;

export function RefreshSourceContact({
  workspace,
  contactId,
}: {
  readonly workspace: WorkspaceSummary;
  readonly contactId: ContactId;
}) {
  const { t } = useI18n();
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
        // The refreshed contact lands in LocalStore through `confirms`; the detail reloads itself.
        setStatus(result.value.outcome);
      }),
    );
  };

  if (!canWriteWorkspace(workspace)) return null;
  return (
    <View className="gap-2">
      <Button
        kind="outlined"
        label={t("mobile.contacts.refreshFromAddressBook")}
        onPress={refresh}
        busy={busy}
      />
      {error !== null && <ProviderError error={error} retry={refresh} />}
      {status !== null && (
        <Banner tone={status === "missing" ? "warning" : "info"} text={t(copy[status])} />
      )}
    </View>
  );
}
