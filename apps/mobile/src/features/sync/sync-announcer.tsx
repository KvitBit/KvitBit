import type { SyncStatus } from "@kvitbit/ui-port/local";
import { useI18n } from "../../i18n/i18n-provider";
import { openWorkspaceSync } from "../../navigation/routes";
import { useOverlay } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { useAttentionRise } from "./use-sync-status";

/** Announces new `attention` out of flow: a toast with Review; the shell badge turns error. */
export function SyncAttentionAnnouncer({ status }: { readonly status: SyncStatus | null }) {
  const { t } = useI18n();
  const overlay = useOverlay();
  const { workspace } = useWorkspace();
  useAttentionRise({
    status,
    announce: () =>
      overlay.toast(t("mobile.sync.needsAttention"), {
        label: t("mobile.sync.review"),
        onPress: () => openWorkspaceSync({ ws: workspace.slug }),
      }),
  });
  return null;
}
