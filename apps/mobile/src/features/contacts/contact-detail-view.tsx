import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import type { Remote } from "@kvitbit/ui-port/api";
import {
  documentRowTitle,
  formatDate,
  formatDateTime,
  formatMoney,
  legalFormLabel,
  parseIsoDate,
} from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { Route } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { Archive, FilePlus2, FileText, Pencil, Receipt, RefreshCw } from "lucide-react-native";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  ListRow,
  RemoteView,
  Section,
  Text,
} from "../../ui";
import type { DashboardDocument } from "../dashboard/model";
import type { ContactExpense } from "./expense-history";
import {
  type ContactRecord,
  canEditContact,
  type RegistryDiffItem,
  type RegistryPreview,
  type summarizeContactReceivables,
} from "./model";

const formatAddress = (contact: ContactRecord): string =>
  Arr.join(
    Arr.filter(
      [
        contact.address.street,
        contact.address.postalCode,
        contact.address.city,
        contact.address.country,
      ],
      (p): p is string => p !== null && p !== "",
    ),
    ", ",
  );

interface ContactDetailViewProps {
  readonly workspace: WorkspaceSummary;
  readonly contact: ContactRecord;
  readonly documents: Remote<ReadonlyArray<DashboardDocument>>;
  readonly onRetryDocuments: () => void;
  readonly receivables: Remote<ReturnType<typeof summarizeContactReceivables> | null>;
  readonly onRetryReceivables: () => void;
  readonly expenses: Remote<ReadonlyArray<ContactExpense>>;
  readonly onRetryExpenses: () => void;
  readonly onEdit: () => void;
  readonly onArchive: () => void;
  readonly archiving: boolean;
  readonly onRefreshAres: () => void;
  readonly refreshingAres: boolean;
  readonly aresDiff: Pick<RegistryPreview, "result" | "items"> | null;
  readonly onApplyAresDiff: () => void;
  readonly onDismissAresDiff: () => void;
  readonly applyingAres: boolean;
  readonly onNavigate: (route: Route) => void;
}

export function ContactDetailView(props: ContactDetailViewProps) {
  const { t, local } = useI18n();
  const { contact, workspace } = props;
  const editable = canEditContact(workspace, contact);

  return (
    <View className="gap-4">
      {workspace.closed && <Banner tone="warning" text={t("shell.closedWorkspace")} />}
      {contact.archived && (
        <Banner
          tone="info"
          text={local({
            cs: "Tento kontakt je archivovaný a nezobrazuje se ve výběrech. Jeho doklady zůstávají zachovány.",
            en: "This contact is archived and hidden from pickers. Its documents remain intact.",
            pl: "Ten kontakt jest zarchiwizowany i nie pojawia się na listach wyboru. Jego dokumenty pozostają bez zmian.",
            sk: "Tento kontakt je archivovaný a nezobrazuje sa vo výberoch. Jeho doklady zostávajú zachované.",
            uk: "Цей контакт архівовано, і він не показується у списках вибору. Його документи залишаються без змін.",
            vi: "Liên hệ này đã được lưu trữ và không hiển thị trong danh sách chọn. Các chứng từ của liên hệ vẫn được giữ nguyên.",
          })}
        />
      )}
      <ContactOverview {...props} editable={editable} />
      <RegistryChanges {...props} />
      <ContactParticulars contact={contact} />
      <ContactBillingDefaults defaults={contact.defaults} />
      <ContactDocuments {...props} />
      <ContactExpenses {...props} />
      {editable && <ContactManagementActions {...props} />}
    </View>
  );
}

function ContactOverview(
  props: Pick<
    ContactDetailViewProps,
    "contact" | "workspace" | "onNavigate" | "refreshingAres" | "onRefreshAres"
  > & { readonly editable: boolean },
) {
  const { t, locale, local } = useI18n();
  const { contact, workspace, editable } = props;
  const ws = workspace.slug;
  const legalForm = legalFormLabel(contact.legalForm, locale);
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <Text variant="titleLarge" className="flex-1">
          {contact.name}
        </Text>
        <View className="flex-row flex-wrap gap-1">
          {Arr.map(contact.roles, (role) => (
            <Badge
              key={role}
              tone={role === "customer" ? "info" : "neutral"}
              label={t(enumKey({ name: "contactRole", value: role }))}
            />
          ))}
          {contact.archived && <Badge tone="draft" label={t("common.action.archive")} />}
        </View>
      </View>

      {legalForm !== null && (
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {legalForm}
        </Text>
      )}

      {contact.registryFetchedAt !== null && (
        <Text variant="meta" color="onSurfaceVariant">
          {local({
            cs: `Z ARES (${formatDateTime({ locale, instant: contact.registryFetchedAt })})`,
            en: `From ARES (${formatDateTime({ locale, instant: contact.registryFetchedAt })})`,
            pl: `Z ARES (${formatDateTime({ locale, instant: contact.registryFetchedAt })})`,
            sk: `Z ARES (${formatDateTime({ locale, instant: contact.registryFetchedAt })})`,
            uk: `З ARES (${formatDateTime({ locale, instant: contact.registryFetchedAt })})`,
            vi: `Từ ARES (${formatDateTime({ locale, instant: contact.registryFetchedAt })})`,
          })}
        </Text>
      )}

      {editable && (
        <View className="mt-1 flex-row flex-wrap gap-2">
          <Button
            label={t("contacts.detail.newInvoice")}
            icon={FilePlus2}
            onPress={() =>
              props.onNavigate({
                _tag: "DocumentNew",
                ws,
                kind: "invoice",
                from: { _tag: "Contact", id: contact.id },
              })
            }
          />
          {contact.ico !== null && (
            <Button
              kind="tonal"
              label={t("contacts.detail.refreshAres")}
              icon={RefreshCw}
              busy={props.refreshingAres}
              onPress={props.onRefreshAres}
            />
          )}
        </View>
      )}
    </Card>
  );
}

function RegistryChanges(
  props: Pick<
    ContactDetailViewProps,
    "aresDiff" | "applyingAres" | "onApplyAresDiff" | "onDismissAresDiff"
  >,
) {
  const { t, locale, local } = useI18n();
  const fieldLabel = (field: RegistryDiffItem["field"]): string => {
    switch (field) {
      case "name":
        return t("common.field.name");
      case "dic":
        return t("common.field.dic");
      case "legalForm":
        return local({
          cs: "Právní forma",
          en: "Legal form",
          pl: "Forma prawna",
          sk: "Právna forma",
          uk: "Організаційно-правова форма",
          vi: "Loại hình pháp lý",
        });
      case "street":
        return t("common.field.street");
      case "city":
        return t("common.field.city");
      case "postalCode":
        return t("common.field.postalCode");
      case "country":
        return t("common.field.country");
    }
  };
  const diffValue = (field: RegistryDiffItem["field"], value: string | null) =>
    (field === "legalForm" ? legalFormLabel(value, locale) : value) ?? t("common.state.notSet");
  if (props.aresDiff === null) return null;
  return (
    <Card>
      <Text variant="titleMedium">
        {local({
          cs: "Změny z ARES",
          en: "Changes from ARES",
          pl: "Zmiany z ARES",
          sk: "Zmeny z ARES",
          uk: "Зміни з ARES",
          vi: "Thay đổi từ ARES",
        })}
      </Text>
      {props.aresDiff.result.terminatedOn !== null && (
        <Banner
          tone="warning"
          text={local({
            cs: `Subjekt byl ukončen dne ${formatDate({ locale, date: props.aresDiff.result.terminatedOn })}.`,
            en: `Entity was terminated on ${formatDate({ locale, date: props.aresDiff.result.terminatedOn })}.`,
            pl: `Podmiot zakończył działalność dnia ${formatDate({ locale, date: props.aresDiff.result.terminatedOn })}.`,
            sk: `Subjekt zanikol dňa ${formatDate({ locale, date: props.aresDiff.result.terminatedOn })}.`,
            uk: `Суб’єкт припинив діяльність ${formatDate({ locale, date: props.aresDiff.result.terminatedOn })}.`,
            vi: `Chủ thể kinh doanh đã chấm dứt hoạt động vào ngày ${formatDate({ locale, date: props.aresDiff.result.terminatedOn })}.`,
          })}
        />
      )}
      {Arr.map(props.aresDiff.items, (item) => (
        <ListRow
          key={item.field}
          title={fieldLabel(item.field)}
          wrapSubtitle={item.field === "legalForm"}
          subtitle={`${diffValue(item.field, item.before)} → ${diffValue(item.field, item.after)}`}
        />
      ))}
      <View className="mt-1 flex-row flex-wrap gap-2">
        <Button
          label={t("common.action.apply")}
          busy={props.applyingAres}
          onPress={props.onApplyAresDiff}
        />
        <Button
          kind="outlined"
          label={t("common.action.cancel")}
          onPress={props.onDismissAresDiff}
        />
      </View>
    </Card>
  );
}

function ContactParticulars({ contact }: { readonly contact: ContactRecord }) {
  const { t, local, locale } = useI18n();
  return (
    <Section title={t("contacts.detail.particulars")}>
      <Card density="list">
        <ListRow title={t("common.field.ico")} trailing={contact.ico ?? t("common.state.notSet")} />
        <ListRow title={t("common.field.dic")} trailing={contact.dic ?? t("common.state.notSet")} />
        <ListRow
          title={local({
            cs: "Právní forma",
            en: "Legal form",
            pl: "Forma prawna",
            sk: "Právna forma",
            uk: "Організаційно-правова форма",
            vi: "Loại hình pháp lý",
          })}
          subtitle={legalFormLabel(contact.legalForm, locale) ?? t("common.state.notSet")}
          wrapSubtitle
        />
        <ListRow title={t("common.field.address")} subtitle={formatAddress(contact)} />
        {contact.phone !== null && (
          <ListRow title={t("common.field.phone")} trailing={contact.phone} />
        )}
        <ListRow
          title={t("contacts.editor.invoicingEmails")}
          subtitle={
            contact.billingEmails.length > 0
              ? Arr.join(contact.billingEmails, ", ")
              : t("common.state.notSet")
          }
        />
        {contact.note !== null && (
          <ListRow title={t("common.field.note")} subtitle={contact.note} />
        )}
      </Card>
    </Section>
  );
}

function ContactBillingDefaults({ defaults }: { readonly defaults: ContactRecord["defaults"] }) {
  const { t } = useI18n();
  const reminderLabel =
    defaults.reminderPolicy === undefined || defaults.reminderPolicy.mode === "inherit"
      ? t("contacts.override.workspaceDefault")
      : defaults.reminderPolicy.mode === "disabled"
        ? t(enumKey({ name: "reminderMode", value: "disabled" }))
        : `${t(enumKey({ name: "reminderMode", value: "custom" }))} (${Arr.join(Arr.map(defaults.reminderPolicy.offsetsDays, String), ", ")})`;
  return (
    <Section title={t("contacts.detail.billingDefaults")}>
      <Card density="list">
        <ListRow
          title={t("contacts.editor.defaults.currency")}
          trailing={defaults.currency ?? t("contacts.override.workspaceDefault")}
          badge={
            defaults.currency !== undefined ? (
              <Badge tone="info" label={t("contacts.override.overridden")} />
            ) : undefined
          }
        />
        <ListRow
          title={t("contacts.editor.defaults.language")}
          trailing={
            defaults.language !== undefined
              ? t(enumKey({ name: "locale", value: defaults.language }))
              : t("contacts.override.workspaceDefault")
          }
          badge={
            defaults.language !== undefined ? (
              <Badge tone="info" label={t("contacts.override.overridden")} />
            ) : undefined
          }
        />
        <ListRow
          title={t("contacts.editor.defaults.dueDays")}
          trailing={
            defaults.dueDays !== undefined
              ? t("common.time.days", { count: defaults.dueDays })
              : t("contacts.override.workspaceDefault")
          }
          badge={
            defaults.dueDays !== undefined ? (
              <Badge tone="info" label={t("contacts.override.overridden")} />
            ) : undefined
          }
        />
        <ListRow
          title={t("contacts.editor.defaults.paymentMethod")}
          trailing={
            defaults.paymentMethod !== undefined
              ? t(enumKey({ name: "paymentMethod", value: defaults.paymentMethod }))
              : t("contacts.override.workspaceDefault")
          }
          badge={
            defaults.paymentMethod !== undefined ? (
              <Badge tone="info" label={t("contacts.override.overridden")} />
            ) : undefined
          }
        />
        <ListRow title={t("contacts.editor.defaults.reminders")} subtitle={reminderLabel} />
        {defaults.defaultNote !== undefined && defaults.defaultNote !== "" && (
          <ListRow title={t("contacts.editor.defaults.note")} subtitle={defaults.defaultNote} />
        )}
      </Card>
    </Section>
  );
}

function ContactDocuments(
  props: Pick<
    ContactDetailViewProps,
    | "contact"
    | "workspace"
    | "receivables"
    | "onRetryReceivables"
    | "documents"
    | "onRetryDocuments"
    | "onNavigate"
  >,
) {
  const { t, locale, local } = useI18n();
  const { contact } = props;
  const ws = props.workspace.slug;
  return (
    <Section
      title={t("contacts.detail.documents")}
      action={
        <Button
          kind="text"
          label={t("common.action.view")}
          onPress={() =>
            props.onNavigate({ _tag: "Documents", ws, query: { contact: contact.id } })
          }
        />
      }
    >
      <RemoteView state={props.receivables} onRetry={props.onRetryReceivables}>
        {(summary) =>
          summary === null ? null : (
            <Card density="list">
              <ListRow
                title={local({
                  cs: "Dlužná částka",
                  en: "Outstanding balance",
                  pl: "Kwota do zapłaty",
                  sk: "Dlžná suma",
                  uk: "Заборгованість",
                  vi: "Số tiền còn nợ",
                })}
                trailing={formatMoney(locale, summary.outstanding)}
              />
              <ListRow
                title={t("reports.suite.receivables.overdue")}
                trailing={String(summary.overdueCount)}
              />
            </Card>
          )
        }
      </RemoteView>
      <RemoteView state={props.documents} onRetry={props.onRetryDocuments}>
        {(docs) =>
          docs.length === 0 ? (
            <Card>
              <EmptyState title={t("common.state.empty")} />
            </Card>
          ) : (
            <Card density="list">
              {Arr.map(docs, (doc) => {
                const row = documentRowTitle({
                  omitContact: true,
                  number: doc.number,
                  date: formatDate({ locale, date: doc.issuedOn }),
                  draftLabel: t(enumKey({ name: "documentKind", value: doc.kind })),
                });
                return (
                  <ListRow
                    key={doc.id}
                    leading={FileText}
                    title={row.title}
                    subtitle={row.meta}
                    trailing={formatMoney(locale, doc.total)}
                    badge={
                      doc.overdue ? (
                        <Badge tone="warning" label={t("enum.badge.overdue")} />
                      ) : undefined
                    }
                    onPress={() =>
                      props.onNavigate({ _tag: "Document", ws, id: doc.id, tab: "preview" })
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

function ContactExpenses(
  props: Pick<ContactDetailViewProps, "workspace" | "expenses" | "onRetryExpenses" | "onNavigate">,
) {
  const { t, locale, local } = useI18n();
  const ws = props.workspace.slug;
  return (
    <Section title={t("expenses.list.title")}>
      <RemoteView state={props.expenses} onRetry={props.onRetryExpenses}>
        {(expenses) =>
          expenses.length === 0 ? (
            <Card>
              <EmptyState
                title={local({
                  cs: "Žádné náklady tohoto kontaktu",
                  en: "No expenses for this contact",
                  pl: "Brak wydatków dla tego kontaktu",
                  sk: "Žiadne náklady tohto kontaktu",
                  uk: "Немає витрат для цього контакту",
                  vi: "Không có chi phí nào cho liên hệ này",
                })}
              />
            </Card>
          ) : (
            <Card density="list">
              {Arr.map(expenses, (expense) => (
                <ListRow
                  key={expense.id}
                  leading={Receipt}
                  title={expense.supplierDocumentNumber ?? t("expenses.editor.title")}
                  {...(expense.issuedOn !== null && parseIsoDate(expense.issuedOn) !== null
                    ? { subtitle: formatDate({ locale, date: expense.issuedOn }) }
                    : {})}
                  {...(expense.total !== null && expense.currency !== null
                    ? {
                        trailing: formatMoney(locale, {
                          amount: expense.total,
                          currency: expense.currency,
                        }),
                      }
                    : {})}
                  badge={
                    expense.status === "incomplete" ? (
                      <Badge tone="warning" label={t("enum.badge.incomplete")} />
                    ) : undefined
                  }
                  onPress={() =>
                    props.onNavigate({ _tag: "Expense", ws, id: expense.id, mode: "view" })
                  }
                />
              ))}
            </Card>
          )
        }
      </RemoteView>
    </Section>
  );
}

function ContactManagementActions(
  props: Pick<ContactDetailViewProps, "onEdit" | "archiving" | "onArchive">,
) {
  const { t } = useI18n();
  return (
    <View className="mt-1 flex-row flex-wrap gap-2">
      <Button
        kind="outlined"
        icon={Pencil}
        label={t("common.action.edit")}
        onPress={props.onEdit}
      />
      <Button
        kind="danger"
        icon={Archive}
        label={t("common.action.archive")}
        busy={props.archiving}
        onPress={props.onArchive}
      />
    </View>
  );
}
