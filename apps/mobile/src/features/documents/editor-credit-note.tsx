import {
  type DocumentId,
  type DocumentSummary,
  type DocumentView,
  type Locale,
  MoneyMath,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { documentRowTitle, formatDate, formatMoney } from "@kvitbit/ui-port/format";
import type { LocalStoreShape } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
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
import { creditNoteErrorCopy, creditNoteValues } from "./credit-form";
import { issueCredit, reviewFailure, useCreditReview } from "./credit-review";
import { useRequestMutation } from "./request-mutation";
import { TOTALS_ROWS } from "./server-preview";
import { PreviewTotalsRows, ServerPreviewCard } from "./server-preview-view";

function useCreditSourceQueries(
  workspaceId: WorkspaceSummary["id"],
  selectedDocId: DocumentId | null,
) {
  const issuedRemote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreShape) =>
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
          : (store: LocalStoreShape) =>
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

  const [selectedDocId, setSelectedDocId] = useState<DocumentId | null>(null);
  const [reason, setReason] = useState("");
  const [correctedOn, setCorrectedOn] = useState<string>(() => todayIsoPrague());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const values = creditNoteValues({
    reason,
    correctedOn,
    mode: "full",
    parsedLines: [],
    quantities: {},
  });
  const { preview, review } = useCreditReview({
    workspaceId: workspace.id,
    documentId: selectedDocId,
    values: Result.isSuccess(values) ? values.success : null,
  });
  const submit = useCreditSubmission({
    workspace,
    selectedDocId,
    values,
    review,
    busy,
    setBusy,
    setError,
  });
  const { t, locale, local } = useI18n();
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
          disabled={selectedDocId === null || (Result.isSuccess(values) && review === null)}
          testID="credit-note-create-submit"
          onPress={() => submit()}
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
        <TextField
          label={t("common.field.date")}
          value={correctedOn}
          onChangeText={setCorrectedOn}
          placeholder="YYYY-MM-DD"
        />
      </Card>
      <ServerPreviewCard preview={preview} rows={TOTALS_ROWS} testID="credit-note-preview">
        {(value) => <PreviewTotalsRows totals={value.totals} testID="credit-note-preview" />}
      </ServerPreviewCard>
    </Screen>
  );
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

function useCreditSubmission({
  workspace,
  selectedDocId,
  values,
  review,
  busy,
  setBusy,
  setError,
}: {
  workspace: WorkspaceSummary;
  selectedDocId: DocumentId | null;
  values: ReturnType<typeof creditNoteValues>;
  review: ReturnType<typeof useCreditReview>["review"];
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (message: string | null) => void;
}) {
  const i18n = useI18n();
  const { t, local } = i18n;
  const runMutation = useRequestMutation(workspace.id);
  const overlay = useOverlay();
  return Effect.fn("submitCreditNote")(function* () {
    if (Result.isFailure(values)) {
      setError(local(creditNoteErrorCopy[values.failure]));
      return;
    }
    if (selectedDocId === null || review === null || busy) return;
    setBusy(true);
    setError(null);
    const res = yield* fromMobilePromise(() =>
      issueCredit({
        runMutation,
        params: { workspaceId: workspace.id, documentId: selectedDocId },
        values: values.success,
        revision: review.revision,
      }),
    );
    setBusy(false);
    if (res._tag === "Err") {
      setError(reviewFailure({ error: res.error, review, i18n }));
      return;
    }
    overlay.toast(t("documents.creditNote.issued", { number: res.value.number ?? "" }));
    navigate(
      { _tag: "Document", ws: workspace.slug, id: res.value.id, tab: "preview" },
      { replace: true },
    );
  }, runFeatureEffect);
}
