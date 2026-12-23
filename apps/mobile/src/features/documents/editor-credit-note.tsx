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
import { requestErrorText, useRequestMutation } from "../shared/request-mutation";
import { runFeatureEffect } from "../shared/ui-effect";
import { parseDocumentSummary, parseLineView, todayIsoPrague } from "./codecs";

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
  const { t, locale } = i18n;
  const submit = useCreditNoteSubmission(workspace, i18n);

  const [selectedDocId, setSelectedDocId] = useState<DocumentId | null>(null);
  const [reason, setReason] = useState("");
  const [correctedOn, setCorrectedOn] = useState<string>(() => todayIsoPrague());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { issuedRemote, selectedDocRemote } = useCreditSourceQueries(workspace.id, selectedDocId);

  return (
    <Screen
      title={t("mobile.documents.newCreditNote")}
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

      <Section title={t("mobile.documents.selectAnIssuedInvoiceOr")}>
        <RemoteView
          state={issuedRemote.state}
          onRetry={issuedRemote.reload}
          loading={<ListSkeleton rows={4} label={t("common.state.loading")} />}
        >
          {(page) => (
            <CreditSourceList
              items={page.items}
              locale={locale}
              t={t}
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
  const { t, text: resolveText } = i18n;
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
      setError(t("mobile.documents.selectTheOriginalDocument"));
      return;
    }
    if (Str.trim(reason) === "") {
      setError(t("mobile.documents.creditNoteReasonRequired"));
      return;
    }
    if (Str.trim(correctedOn) !== "" && parseIsoDate(correctedOn) === undefined) {
      setError(t("mobile.documents.useYyyyMmDdFormat"));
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
      setError(requestErrorText(res.error, { t, text: resolveText }));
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
  t,
  selectedDocId,
  onSelect,
}: {
  readonly items: readonly DocumentSummary[];
  readonly locale: Locale;
  readonly t: I18n["t"];
  readonly selectedDocId: DocumentId | null;
  readonly onSelect: (id: DocumentId) => void;
}) {
  const eligible = Arr.filter(
    Arr.map(items, parseDocumentSummary),
    (doc) => doc.kind === "invoice" || doc.kind === "payment_tax_document",
  );
  if (eligible.length === 0) {
    return <EmptyState title={t("mobile.documents.noIssuedInvoicesToCredit")} />;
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
