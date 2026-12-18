import type { DocumentView } from "@kvitbit/domain/contract";
import { formatDateTime } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import Copy from "lucide-react-native/icons/copy";
import Link2 from "lucide-react-native/icons/link-2";
import Share2 from "lucide-react-native/icons/share-2";
import { View } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import {
  Button,
  Card,
  EmptyState,
  ListRow,
  ListSkeleton,
  RemoteView,
  Section,
  Text,
} from "../../ui";
import type { DetailActions } from "./detail-actions";
import type { DetailRemotes } from "./detail-remotes";

interface ShareLinkProps {
  readonly doc: DocumentView;
  readonly i18n: I18n;
  readonly numberLabel: string;
  readonly canManageShareLink: boolean;
  readonly handlers: DetailActions;
  readonly busyAction: string | null;
}

export function DetailShare({
  shareViewsRemote,
  ...props
}: ShareLinkProps & { readonly shareViewsRemote: DetailRemotes["shareViewsRemote"] }) {
  const { doc, i18n } = props;
  const { t } = i18n;
  return (
    <View className="gap-4">
      <Section title={t("documents.share.title")}>
        <Card>
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {t("documents.share.body")}
          </Text>
          <ShareLink {...props} />
        </Card>
      </Section>
      {doc.share !== null && (
        <ShareViews views={doc.share.views} i18n={i18n} shareViewsRemote={shareViewsRemote} />
      )}
    </View>
  );
}

function ShareLink({
  doc,
  i18n,
  numberLabel,
  canManageShareLink,
  handlers,
  busyAction,
}: ShareLinkProps) {
  const { t, local } = i18n;
  const { handleCreateShareLink } = handlers;
  if (doc.share !== null) {
    return (
      <ActiveShareLink
        doc={doc}
        share={doc.share}
        i18n={i18n}
        numberLabel={numberLabel}
        canManageShareLink={canManageShareLink}
        handlers={handlers}
        busyAction={busyAction}
      />
    );
  }
  return canManageShareLink ? (
    <Button
      kind="filled"
      icon={Link2}
      label={t("documents.share.create")}
      busy={busyAction === "shareCreate"}
      testID="share-link-create"
      onPress={() => handleCreateShareLink(doc)}
    />
  ) : (
    <Text variant="meta" color="onSurfaceVariant">
      {local({
        cs: "Odkaz pro sdílení je k dispozici po vystavení dokladu.",
        en: "Share links are available once the document is issued.",
        pl: "Linki do udostępnienia są dostępne po wystawieniu dokumentu.",
        sk: "Zdieľané odkazy sú k dispozícii po vystavení dokladu.",
        uk: "Посилання для доступу стануть доступні після виставлення документа.",
        vi: "Liên kết chia sẻ sẽ khả dụng sau khi chứng từ được phát hành.",
      })}
    </Text>
  );
}

function ActiveShareLink({
  doc,
  share,
  i18n: { t, locale },
  numberLabel,
  canManageShareLink,
  handlers,
  busyAction,
}: ShareLinkProps & { readonly share: NonNullable<DocumentView["share"]> }) {
  const {
    handleCopyShareLink,
    handleShareLinkSheet,
    handleCreateShareLink,
    handleRevokeShareLink,
  } = handlers;
  return (
    <>
      <Text variant="bodyMedium" selectable testID="share-link-url">
        {share.url}
      </Text>
      <Text variant="meta" color="onSurfaceVariant">
        {share.views > 0
          ? t("documents.share.views", { count: share.views })
          : t("documents.share.noViews")}
        {share.lastViewedAt !== null
          ? ` · ${t("documents.detail.lastViewed", {
              date: formatDateTime({ locale, instant: share.lastViewedAt }),
            })}`
          : ""}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <Button
          kind="filled"
          icon={Copy}
          label={t("documents.share.copy")}
          testID="share-link-copy"
          onPress={() => handleCopyShareLink(share.url)}
        />
        <Button
          kind="tonal"
          icon={Share2}
          label={t("documents.share.share")}
          onPress={() => handleShareLinkSheet(share.url, numberLabel)}
        />
        {canManageShareLink && (
          <>
            <Button
              kind="outlined"
              icon={Link2}
              label={t("documents.share.regenerate")}
              busy={busyAction === "shareCreate"}
              onPress={() => handleCreateShareLink(doc)}
            />
            <Button
              kind="danger"
              label={t("documents.share.revoke")}
              busy={busyAction === "shareRevoke"}
              testID="share-link-revoke"
              onPress={() => handleRevokeShareLink(doc)}
            />
          </>
        )}
      </View>
    </>
  );
}

function ShareViews({
  views,
  i18n: { t, locale },
  shareViewsRemote,
}: {
  readonly views: number;
  readonly i18n: I18n;
  readonly shareViewsRemote: DetailRemotes["shareViewsRemote"];
}) {
  return (
    <Section title={t("documents.share.views", { count: views })}>
      <RemoteView
        state={shareViewsRemote.state}
        onRetry={shareViewsRemote.reload}
        loading={<ListSkeleton rows={2} showLeading={false} label={t("common.state.loading")} />}
      >
        {(viewsPage) =>
          viewsPage.items.length === 0 ? (
            <EmptyState title={t("documents.share.noViews")} />
          ) : (
            <Card density="list">
              {Arr.map(viewsPage.items, (ev) => (
                <ListRow
                  key={ev.id}
                  title={t(enumKey({ name: "shareEvent", value: ev.kind }))}
                  subtitle={`${t(enumKey({ name: "device", value: ev.device }))} · ${formatDateTime({ locale, instant: ev.at })}`}
                />
              ))}
            </Card>
          )
        }
      </RemoteView>
    </Section>
  );
}
