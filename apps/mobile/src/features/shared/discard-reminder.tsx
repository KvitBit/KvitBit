import type { WorkspaceId } from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi } from "../../runtime/api-runtime";
import { Button, useOverlay } from "../../ui";
import { forkFeatureEffect } from "./ui-effect";

export function DiscardReminder({
  workspaceId,
  row,
}: {
  readonly workspaceId: WorkspaceId;
  readonly row: { readonly intentId: string; readonly requestKey: string };
}) {
  const { t, text } = useI18n();
  const overlay = useOverlay();
  const api = useApi();
  const discard = () =>
    forkFeatureEffect(
      Effect.gen(function* () {
        const confirmed = yield* Effect.promise(() =>
          overlay.confirm({
            title: t("common.action.discard"),
            body: t("common.state.unsaved"),
            confirmLabel: t("common.action.discard"),
            cancelLabel: t("common.action.cancel"),
            destructive: true,
          }),
        );
        if (!confirmed) return;
        const result = yield* Effect.promise(() =>
          api.store((store) =>
            store.discard({ _tag: "Workspace", workspaceId }, row.intentId, row.requestKey),
          ),
        );
        if (result._tag === "Err") overlay.toast(text(describeError(result.error).text));
      }),
    );
  return <Button kind="text" label={t("common.action.discard")} onPress={discard} />;
}
