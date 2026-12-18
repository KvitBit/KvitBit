import {
  type DocumentId,
  type DocumentSummary,
  type DocumentView,
  IsoDate,
  type Locale,
  MoneyMath,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { idempotencyHeaders } from "@kvitbit/ui-port/api";
import { documentRowTitle, formatDate, formatMoney, parseIsoDate } from "@kvitbit/ui-port/format";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { router } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import type { I18n } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useScopedStoreRemote } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import {
  Banner,
  Button,
  Card,
  DateField,
  EmptyState,
  ListRow,
  ListSkeleton,
  RemoteView,
  Screen,
  Section,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { runFeatureEffect } from "../ui-effect";
import { parseDocumentSummary, parseLineView, todayIsoPrague } from "./codecs";
import { requestErrorText, useRequestMutation } from "./request-mutation";

function useCreditSourceQueries(
  workspaceId: WorkspaceSummary["id"],
  selectedDocId: DocumentId | null,
) {
  const issuedRemote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store
          .list({
            collection: "documents",
            workspaceId,
            query: { status: "issued", limit: 100 },
          })
          .pipe(Effect.map((listed) => listed.value)),
      [workspaceId],
    ),
    workspaceId,
    collections: ["documents"],
  });
  const selectedDocRemote = useScopedStoreRemote({
    call: useMemo(
      () =>
        selectedDocId === null
          ? null
          : (store: LocalStoreService) =>
              store
                .get({ collection: "documents", workspaceId, id: selectedDocId })
                .pipe(Effect.map((got) => got.value)),
      [workspaceId, selectedDocId],
    ),
    workspaceId,
    collections: ["documents"],
  });
  return { issuedRemote, selectedDocRemote };
}

export function CreditNoteCreatorScreen() {
  const { workspace } = useWorkspace();
  const i18n = useI18n();
  const { t, locale, local } = i18n;
  const submit = useCreditNoteSubmission(workspace, i18n);

  const [selectedDocId, setSelectedDocId] = useState<DocumentId | null>(null);
  const [reason, setReason] = useState("");
  const [correctedOn, setCorrectedOn] = useState<string>(() => todayIsoPrague());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { issuedRemote, selectedDocRemote } = useCreditSourceQueries(workspace.id, selectedDocId);

  return (
    <Screen
      title={local({
        cs: "Nový dobropis",
        en: "New credit note",
        pl: "Nowa faktura korygująca",
        sk: "Nový opravný daňový doklad",
        uk: "Новий коригувальний податковий документ",
        vi: "Hóa đơn điều chỉnh mới",
      })}
      back={() => leaveCreditNoteCreator(workspace.slug)}
      footer={
        <Button
          kind="filled"
          label={t("documents.creditNote.submit")}
          busy={busy}
          disabled={selectedDocId === null}
          testID="credit-note-create-submit"
          onPress={() => submit({ selectedDocId, reason, correctedOn, setBusy, setError })}
        />
      }
    >
      {error !== null && <Banner text={error} />}
      <Banner tone="info" text={t("documents.creditNote.inheritsRate")} />

      <Section
        title={local({
          cs: "Vyberte vystavenou fakturu nebo daňový doklad",
          en: "Select an issued invoice or payment tax document",
          pl: "Wybierz wystawioną fakturę lub fakturę zaliczkową",
          sk: "Vyberte vystavenú faktúru alebo daňový doklad k prijatej platbe",
          uk: "Виберіть виставлений рахунок-фактуру або податковий документ до отриманого платежу",
          vi: "Chọn hóa đơn hoặc chứng từ thuế cho khoản thanh toán đã phát hành",
        })}
      >
        <RemoteView
          state={issuedRemote.state}
          onRetry={issuedRemote.reload}
          loading={<ListSkeleton rows={4} label={t("common.state.loading")} />}
        >
          {(page) => (
            <CreditSourceList
              items={page.items}
              locale={locale}
              local={local}
              selectedDocId={selectedDocId}
              onSelect={setSelectedDocId}
            />
          )}
        </RemoteView>
      </Section>

      {selectedDocRemote.state._tag === "Ready" && (
        <Section title={t("documents.editor.section.lines")}>
          <CreditSourceLines document={selectedDocRemote.state.value} locale={locale} />
        </Section>
      )}

      <Card>
        <TextField
          label={t("documents.creditNote.reason")}
          placeholder={t("documents.creditNote.reasonHint")}
          value={reason}
          onChangeText={setReason}
          testID="credit-note-create-reason"
        />
        <DateField
          label={t("common.field.date")}
          value={correctedOn}
          onChange={setCorrectedOn}
          clearable
          testID="credit-note-create-date"
        />
      </Card>
    </Screen>
  );
}

function useCreditNoteSubmission(workspace: WorkspaceSummary, i18n: I18n) {
  const { t, local, text: resolveText } = i18n;
  const runMutation = useRequestMutation(workspace.id);
  const overlay = useOverlay();

  return Effect.fn("submit")(function* ({
    selectedDocId,
    reason,
    correctedOn,
    setBusy,
    setError,
  }: {
    readonly selectedDocId: DocumentId | null;
    readonly reason: string;
    readonly correctedOn: string;
    readonly setBusy: (busy: boolean) => void;
    readonly setError: (error: string | null) => void;
  }) {
    if (selectedDocId === null) {
      setError(
        local({
          cs: "Vyberte původní doklad.",
          en: "Select the original document.",
          pl: "Wybierz dokument pierwotny.",
          sk: "Vyberte pôvodný doklad.",
          uk: "Виберіть початковий документ.",
          vi: "Chọn chứng từ gốc.",
        }),
      );
      return;
    }
    if (Str.trim(reason) === "") {
      setError(
        local({
          cs: "Zadejte důvod opravy.",
          en: "Enter a correction reason.",
          pl: "Wpisz przyczynę korekty.",
          sk: "Zadajte dôvod opravy.",
          uk: "Введіть причину коригування.",
          vi: "Nhập lý do điều chỉnh.",
        }),
      );
      return;
    }
    if (Str.trim(correctedOn) !== "" && parseIsoDate(correctedOn) === undefined) {
      setError(
        local({
          cs: "Použijte formát RRRR-MM-DD.",
          en: "Use YYYY-MM-DD format.",
          pl: "Użyj formatu RRRR-MM-DD.",
          sk: "Použite formát RRRR-MM-DD.",
          uk: "Використовуйте формат РРРР-ММ-ДД.",
          vi: "Dùng định dạng YYYY-MM-DD.",
        }),
      );
      return;
    }
    setBusy(true);
    setError(null);
    const correction = { reason: Str.trim(reason), lines: "full" as const };
    const payload =
      Str.trim(correctedOn) === ""
        ? correction
        : { ...correction, correctedOn: IsoDate.make(correctedOn) };
    const res = yield* fromMobilePromise(() =>
      runMutation(`documents.correct:${selectedDocId}`, payload, (api, key) =>
        api.documents.correct({
          params: { workspaceId: workspace.id, documentId: selectedDocId },
          headers: idempotencyHeaders(key),
          payload,
        }),
      ),
    );
    setBusy(false);
    if (res._tag === "Err") {
      setError(requestErrorText(res.error, { local, text: resolveText }));
      return;
    }
    overlay.toast(t("documents.creditNote.issued", { number: res.value.number ?? "" }));
    navigate(
      { _tag: "Document", ws: workspace.slug, id: res.value.id, tab: "preview" },
      { replace: true },
    );
  }, runFeatureEffect);
}

function CreditSourceList({
  items,
  locale,
  local,
  selectedDocId,
  onSelect,
}: {
  readonly items: readonly DocumentSummary[];
  readonly locale: Locale;
  readonly local: I18n["local"];
  readonly selectedDocId: DocumentId | null;
  readonly onSelect: (id: DocumentId) => void;
}) {
  const eligible = Arr.filter(
    Arr.map(items, parseDocumentSummary),
    (doc) => doc.kind === "invoice" || doc.kind === "payment_tax_document",
  );
  if (eligible.length === 0) {
    return (
      <EmptyState
        title={local({
          cs: "Žádné vystavené faktury k opravě",
          en: "No issued invoices to credit",
          pl: "Brak wystawionych faktur do skorygowania",
          sk: "Žiadne vystavené faktúry na opravu",
          uk: "Немає виставлених рахунків для коригування",
          vi: "Không có hóa đơn đã phát hành nào để điều chỉnh",
        })}
      />
    );
  }
  return (
    <Card density="list">
      {Arr.map(eligible, (doc) => {
        const row = documentRowTitle({
          contactName: doc.contact.name,
          number: doc.number,
          date: formatDate({ locale, date: doc.issuedOn }),
          fallbackLabel: doc.id,
        });
        return (
          <ListRow
            key={doc.id}
            testID={`credit-source-${doc.id}`}
            title={row.title}
            subtitle={row.meta}
            trailing={formatMoney(locale, doc.total)}
            badge={
              selectedDocId === doc.id ? (
                <Text variant="labelSmall" color="primary">
                  ✓
                </Text>
              ) : undefined
            }
            onPress={() => onSelect(doc.id)}
          />
        );
      })}
    </Card>
  );
}

function CreditSourceLines({
  document,
  locale,
}: {
  readonly document: DocumentView;
  readonly locale: Locale;
}) {
  return (
    <Card density="list">
      {Arr.map(document.lines, (raw) => {
        const line = parseLineView(raw);
        return (
          <ListRow
            key={line.id}
            title={line.description}
            trailing={formatMoney(
              locale,
              MoneyMath.make(line.amount, document.totals.gross.currency),
            )}
          />
        );
      })}
    </Card>
  );
}

function leaveCreditNoteCreator(workspaceSlug: WorkspaceSummary["slug"]) {
  if (router.canGoBack()) router.back();
  else navigate({ _tag: "Documents", ws: workspaceSlug, query: {} }, { replace: true });
}
