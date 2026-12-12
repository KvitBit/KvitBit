import type { WorkspaceSlug, WorkspaceSummary } from "@kvitbit/domain/contract";
import type { Remote } from "@kvitbit/ui-port/api";
import { documentRowTitle, formatDate, formatDateTime, formatMoney } from "@kvitbit/ui-port/format";
import { type EnumKey, enumKey } from "@kvitbit/ui-port/i18n";
import type { Route } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { FileText } from "lucide-react-native";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Badge,
  type BadgeTone,
  Button,
  Card,
  EmptyState,
  ListRow,
  ListSkeleton,
  RemoteView,
  Section,
} from "../../ui";
import { DocumentQuickActions } from "../documents/quick-actions";
import type { ReceivableDocumentRow } from "../reports/model";
import {
  canWriteWorkspace,
  type DashboardActivity,
  type DashboardDocument,
  type RecentDashboardDocuments,
} from "./model";

const badgeForDocument = (
  doc: DashboardDocument,
): { readonly key: EnumKey<"badge">; readonly tone: BadgeTone } => {
  if (doc.status === "draft") return { key: "enum.badge.draft", tone: "draft" };
  if (doc.status === "cancelled") return { key: "enum.badge.cancelled", tone: "neutral" };
  if (doc.overdue) return { key: "enum.badge.overdue", tone: "warning" };
  if (doc.settlement === "paid") return { key: "enum.badge.paid", tone: "success" };
  if (doc.settlement === "partially_paid") {
    return { key: "enum.badge.partially_paid", tone: "info" };
  }
  if (doc.settlement === "credited") return { key: "enum.badge.credited", tone: "neutral" };
  if (doc.kind === "proforma") return { key: "enum.badge.proforma", tone: "proforma" };
  return { key: "enum.badge.issued", tone: "info" };
};

export function OverdueDocuments({
  ws,
  workspace,
  canWrite,
  onNavigate,
  state,
  onRetry,
  openReceivables,
  onActionComplete,
}: {
  readonly ws: WorkspaceSlug;
  readonly workspace: WorkspaceSummary;
  readonly canWrite: boolean;
  readonly onNavigate: (route: Route) => void;
  readonly state: Remote<ReadonlyArray<ReceivableDocumentRow>>;
  readonly onRetry: () => void;
  readonly openReceivables: () => void;
  readonly onActionComplete: () => void;
}) {
  const { t, locale } = useI18n();
  return (
    <Section
      title={t("dashboard.overdue.title")}
      action={<Button kind="text" label={t("common.action.view")} onPress={openReceivables} />}
      className="flex-1"
    >
      <RemoteView
        state={state}
        onRetry={onRetry}
        loading={<ListSkeleton rows={3} label={t("common.state.loading")} />}
      >
        {(docs) =>
          docs.length === 0 ? (
            <Card className="flex-1 justify-center">
              <EmptyState title={t("dashboard.overdue.empty")} />
            </Card>
          ) : (
            <Card density="list" className="flex-1">
              {Arr.map(docs, (doc) => {
                const row = documentRowTitle({
                  contactName: doc.contact.name,
                  number: doc.number,
                  date: doc.dueOn === null ? null : formatDate({ locale, date: doc.dueOn }),
                  fallbackLabel: t(enumKey({ name: "documentKind", value: doc.kind })),
                });
                const eligible = !workspace.closed && doc.kind === "invoice";
                return (
                  <View key={doc.id} className="flex-row items-center">
                    <View className="min-w-0 flex-1">
                      <ListRow
                        layout="stacked"
                        {...(!eligible ? { leading: FileText } : {})}
                        title={row.title}
                        subtitle={row.meta}
                        trailing={formatMoney(locale, doc.outstanding)}
                        badge={<Badge tone="warning" label={t("enum.badge.overdue")} />}
                        {...(eligible ? { chevron: false } : {})}
                        onPress={() =>
                          onNavigate({ _tag: "Document", ws, id: doc.id, tab: "preview" })
                        }
                      />
                    </View>
                    {eligible && (
                      <DocumentQuickActions
                        documentId={doc.id}
                        workspace={workspace}
                        invoiceNumber={doc.number}
                        canRecordPayment={canWrite}
                        canCopyShareLink
                        onActionComplete={onActionComplete}
                        testID={`dashboard-quick-actions-${doc.id}`}
                      />
                    )}
                  </View>
                );
              })}
            </Card>
          )
        }
      </RemoteView>
    </Section>
  );
}

export function RecentActivity({
  ws,
  onNavigate,
  state,
  onRetry,
}: {
  readonly ws: WorkspaceSlug;
  readonly onNavigate: (route: Route) => void;
  readonly state: Remote<ReadonlyArray<DashboardActivity>>;
  readonly onRetry: () => void;
}) {
  const { t, locale, local } = useI18n();
  return (
    <Section title={t("dashboard.recent.title")} className="flex-1">
      <RemoteView
        state={state}
        onRetry={onRetry}
        loading={<ListSkeleton rows={3} label={t("common.state.loading")} />}
      >
        {(events) =>
          events.length === 0 ? (
            <Card className="flex-1 justify-center">
              <EmptyState title={t("dashboard.recent.empty")} />
            </Card>
          ) : (
            <Card density="list" className="flex-1">
              {Arr.map(events, ({ id, document, kind, at }) => {
                const row = documentRowTitle({
                  contactName: document.contactName,
                  number: document.number,
                  date: formatDateTime({ locale, instant: at }),
                  fallbackLabel: t(enumKey({ name: "documentKind", value: document.kind })),
                });
                return (
                  <ListRow
                    key={id}
                    leading={FileText}
                    title={row.title}
                    subtitle={row.meta}
                    trailing={formatMoney(locale, document.total)}
                    badge={
                      <Badge
                        tone={kind === "paid" ? "success" : "info"}
                        label={
                          kind === "paid"
                            ? local({
                                cs: "Platba zaznamenána",
                                en: "Payment recorded",
                                pl: "Płatność zarejestrowana",
                                sk: "Platba zapísaná",
                                uk: "Платіж записано",
                                vi: "Đã ghi nhận thanh toán",
                              })
                            : t(enumKey({ name: "badge", value: kind }))
                        }
                      />
                    }
                    onPress={() =>
                      onNavigate({ _tag: "Document", ws, id: document.id, tab: "preview" })
                    }
                  />
                );
              })}
            </Card>
          )
        }
      </RemoteView>
    </Section>
  );
}

export function RecentDocuments({
  ws,
  workspace,
  onNavigate,
  state,
  onRetry,
  onActionComplete,
}: {
  readonly ws: WorkspaceSlug;
  readonly workspace: WorkspaceSummary;
  readonly onNavigate: (route: Route) => void;
  readonly state: Remote<RecentDashboardDocuments>;
  readonly onRetry: () => void;
  readonly onActionComplete: () => void;
}) {
  const { t, locale, local } = useI18n();
  return (
    <Section
      title={local({
        cs: "Poslední doklady",
        en: "Recent documents",
        pl: "Ostatnie dokumenty",
        sk: "Nedávne doklady",
        uk: "Останні документи",
        vi: "Chứng từ gần đây",
      })}
      action={
        <Button
          kind="text"
          label={t("common.action.view")}
          onPress={() => onNavigate({ _tag: "Documents", ws, query: {} })}
        />
      }
      className="flex-1"
    >
      <RemoteView
        state={state}
        onRetry={onRetry}
        loading={<ListSkeleton rows={3} label={t("common.state.loading")} />}
      >
        {({ items: docs }) =>
          docs.length === 0 ? (
            <Card className="flex-1 justify-center">
              <EmptyState
                title={local({
                  cs: "Zatím žádné doklady",
                  en: "No documents yet",
                  pl: "Nie ma jeszcze dokumentów",
                  sk: "Zatiaľ žiadne doklady",
                  uk: "Документів поки немає",
                  vi: "Chưa có chứng từ nào",
                })}
              />
            </Card>
          ) : (
            <Card density="list" className="flex-1">
              {Arr.map(docs, (doc) => {
                const badge = badgeForDocument(doc);
                const issuedInvoice = doc.kind === "invoice" && doc.status === "issued";
                const hasQuickActions = !workspace.closed && issuedInvoice;
                const row = documentRowTitle({
                  contactName: doc.contactName,
                  number: doc.number,
                  date: formatDate({ locale, date: doc.issuedOn }),
                  fallbackLabel: t(enumKey({ name: "documentKind", value: doc.kind })),
                });
                return (
                  <View key={doc.id} className="flex-row items-center">
                    <View className="min-w-0 flex-1">
                      <ListRow
                        layout="stacked"
                        {...(!hasQuickActions ? { leading: FileText } : {})}
                        title={row.title}
                        subtitle={row.meta}
                        trailing={formatMoney(locale, doc.total)}
                        badge={<Badge tone={badge.tone} label={t(badge.key)} />}
                        {...(hasQuickActions ? { chevron: false } : {})}
                        onPress={() =>
                          onNavigate({ _tag: "Document", ws, id: doc.id, tab: "preview" })
                        }
                      />
                    </View>
                    {hasQuickActions && (
                      <DocumentQuickActions
                        documentId={doc.id}
                        workspace={workspace}
                        invoiceNumber={doc.number}
                        canRecordPayment={
                          canWriteWorkspace(workspace) &&
                          (doc.settlement === "unpaid" || doc.settlement === "partially_paid")
                        }
                        canCopyShareLink
                        onActionComplete={onActionComplete}
                        testID={`recent-document-quick-actions-${doc.id}`}
                      />
                    )}
                  </View>
                );
              })}
            </Card>
          )
        }
      </RemoteView>
    </Section>
  );
}
