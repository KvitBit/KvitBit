import type { RecordPaymentInput } from "@kvitbit/api-contract";
import type {
  ExpenseId,
  ExpenseView,
  PaymentId,
  PaymentMethod,
  WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { IsoDate, MoneyMath } from "@kvitbit/domain/contract";
import { describeError, idempotencyHeaders, ifMatchHeaders, UiError } from "@kvitbit/ui-port/api";
import { parseIsoDate } from "@kvitbit/ui-port/format";
import type { LocalStoreShape, OnlineClient } from "@kvitbit/ui-port/local";
import type { AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import type * as Types from "effect/Types";
import { Edit3, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { I18n, LocalCopy } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { type LocalFile, useTransfer } from "../../platform/transfer";
import type { RemoteHandle } from "../../runtime/api-runtime";
import { type ApiRunner, useApi, useRemote, useScopedStoreRemote } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { Banner, DetailCardSkeleton, IconButton, RemoteView, Screen, useOverlay } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { canWriteWorkspace } from "../dashboard/model";
import { usePaymentMutation, useRequestMutation } from "../documents/request-mutation";
import { AutosaveStatus } from "../shared/autosave-status";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
  type WriteAdapter,
} from "../shared/use-autosave";
import { runFeatureEffect } from "../ui-effect";
import { defaultReceiptPicker, type ReceiptPicker } from "./capture-picker";
import { ExpenseDetailView, RejectedExpenseReceipts } from "./expense-detail-view";
import { ExpenseEditor, type ExpenseFormUpdater } from "./expense-editor";
import {
  buildExpensePayload,
  decodeExpenseDetail,
  type ExpenseAttachmentData,
  type ExpenseDetailData,
  type ExpenseFormState,
  emptyExpenseForm,
  expenseFormFromDetail,
  remainingAmount,
  todayIsoDate,
  validateAttachmentFile,
} from "./model";
import { useRejectedReceipts } from "./use-expense-capture";

interface ExpenseActionContext {
  readonly api: ApiRunner;
  readonly detailRemote: RemoteHandle<ExpenseView>;
  readonly expenseId: ExpenseId | null;
  readonly i18n: I18n;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly workspace: WorkspaceSummary;
  readonly writable: boolean;
}

interface ExpenseMutationContext extends ExpenseActionContext {
  readonly setBannerError: (error: string | null) => void;
}

interface ExpenseDetailScreenProps {
  readonly expenseId: ExpenseId | "new";
  readonly initialMode?: "view" | "edit";
  readonly picker?: ReceiptPicker;
}

export function ExpenseDetailScreen(props: ExpenseDetailScreenProps) {
  const isNew = props.expenseId === "new";
  const expenseId = isNew ? null : props.expenseId;
  const { workspace } = useWorkspace();
  const writable = canWriteWorkspace(workspace);
  const i18n = useI18n();
  const api = useApi();
  const overlay = useOverlay();
  const rejectedReceipts = useRejectedReceipts(expenseId);
  const { detailRemote, paymentsRemote, loadedDetail } = useExpenseRemotes(workspace.id, expenseId);
  const context = { api, detailRemote, expenseId, i18n, overlay, workspace, writable };
  const editor = useExpenseEditor(context, { isNew, initialMode: props.initialMode, loadedDetail });
  const mutationContext = { ...context, setBannerError: editor.setBannerError };
  const payments = useExpensePayments(mutationContext, paymentsRemote);
  const attachments = useExpenseAttachments(mutationContext, props.picker ?? defaultReceiptPicker);
  const handleDeleteExpense = useDeleteExpense(mutationContext, loadedDetail, rejectedReceipts);
  const { t } = i18n;

  if (isNew && !writable) {
    return (
      <Screen title={t("expenses.list.new")} back>
        <Banner text={t(workspace.closed ? "shell.closedWorkspace" : "error.forbidden")} />
      </Screen>
    );
  }

  if (writable && editor.mode === "edit") {
    return (
      <Screen
        title={isNew ? t("expenses.list.new") : t("expenses.editor.title")}
        back={isNew ? true : editor.backFromEdit}
      >
        <ExpenseEditor
          form={editor.form}
          onFieldChange={editor.onFieldChange}
          onBlur={editor.onBlur}
          errMsg={editor.errMsg}
          autosaveStatus={
            <AutosaveStatus
              state={editor.autosave.state}
              onRetry={editor.autosave.retry}
              onReload={editor.reloadFromServer}
            />
          }
          bannerError={editor.bannerError}
          rejectedReceipts={<RejectedExpenseReceipts writable={writable} {...rejectedReceipts} />}
        />
      </Screen>
    );
  }

  return (
    <Screen
      title={t("expenses.editor.title")}
      back
      onRefresh={() => {
        detailRemote.reload();
        paymentsRemote.reload();
      }}
      refreshing={detailRemote.state._tag === "Loading"}
      actions={
        <ExpenseDetailActions
          canEdit={writable && loadedDetail !== null}
          startEdit={editor.startEdit}
          onDelete={handleDeleteExpense}
        />
      }
    >
      {editor.bannerError !== null && <Banner text={editor.bannerError} />}
      <RemoteView
        state={detailRemote.state}
        onRetry={detailRemote.reload}
        loading={<DetailCardSkeleton rows={5} label={t("common.state.loading")} />}
      >
        {(raw) => (
          <ExpenseDetailView
            raw={raw}
            payments={{ ...payments, writable, paymentsRemote }}
            attachments={{
              ...attachments,
              writable,
              rejectedReceipts: { ...rejectedReceipts, writable },
            }}
          />
        )}
      </RemoteView>
    </Screen>
  );
}

function ExpenseDetailActions({
  canEdit,
  startEdit,
  onDelete,
}: {
  readonly canEdit: boolean;
  readonly startEdit: () => void;
  readonly onDelete: () => void;
}) {
  const { t } = useI18n();
  if (!canEdit) return null;
  return (
    <>
      <IconButton icon={Edit3} label={t("common.action.edit")} onPress={startEdit} />
      <IconButton icon={Trash2} label={t("common.action.delete")} onPress={onDelete} />
    </>
  );
}

function useExpenseRemotes(workspaceId: WorkspaceSummary["id"], expenseId: ExpenseId | null) {
  const detailRemote = useScopedStoreRemote({
    call: useMemo(
      () =>
        expenseId === null
          ? null
          : (store: LocalStoreShape) =>
              store
                .get({ collection: "expenses", workspaceId, id: expenseId })
                .pipe(Effect.map((got) => got.value)),
      [workspaceId, expenseId],
    ),
    workspaceId,
    collections: ["expenses"],
  });

  const paymentsRemote = useRemote({
    workspaceId,
    collections: ["expenses"],
    call: useMemo(
      () =>
        expenseId === null
          ? null
          : (client: OnlineClient) =>
              client.payments.listForExpense({ params: { workspaceId, expenseId } }),
      [workspaceId, expenseId],
    ),
  });

  const loadedDetail = useMemo(
    () =>
      detailRemote.state._tag === "Ready" ? decodeExpenseDetail(detailRemote.state.value) : null,
    [detailRemote.state],
  );
  return { detailRemote, paymentsRemote, loadedDetail };
}

interface ExpenseEditorOptions {
  readonly isNew: boolean;
  readonly initialMode: ExpenseDetailScreenProps["initialMode"];
  readonly loadedDetail: ExpenseDetailData | null;
}

function useExpenseEditor(context: ExpenseActionContext, options: ExpenseEditorOptions) {
  const { writable, workspace } = context;
  const { isNew, initialMode, loadedDetail } = options;
  const runMutation = useRequestMutation(workspace.id);
  const [mode, setMode] = useState<"view" | "edit">(isNew ? "edit" : (initialMode ?? "view"));
  const [form, setForm] = useState<ExpenseFormState>(() => emptyExpenseForm());
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [bannerError, setBannerError] = useState<string | null>(null);

  const formRef = useRef(form);
  formRef.current = form;
  const detailRef = useRef<ExpenseDetailData | null>(null);
  const createdRef = useRef<ExpenseDetailData | null>(null);
  const [pendingBack, setPendingBack] = useState<boolean>(false);

  useSyncExpenseForm(loadedDetail, mode, setForm, detailRef);

  const autosave = useExpenseAutosave({
    context,
    isNew,
    runMutation,
    formRef,
    detailRef,
    createdRef,
    setFieldErrors,
    setBannerError,
    workspaceSlug: workspace.slug,
  });

  usePendingBackOnSettle(
    pendingBack,
    autosave.state.status._tag,
    setPendingBack,
    setMode,
    setBannerError,
  );

  const callbacks = useExpenseEditorCallbacks({
    writable,
    loadedDetail,
    context,
    formRef,
    detailRef,
    autosave,
    setForm,
    setFieldErrors,
    setBannerError,
    setMode,
    setPendingBack,
  });

  return {
    mode,
    form,
    ...callbacks,
    onBlur: autosave.flush,
    autosave,
    bannerError,
    setBannerError,
    errMsg: (key: string) => expenseFieldError(fieldErrors[key], context.i18n),
  };
}

function usePendingBackOnSettle(
  pendingBack: boolean,
  tag: ReturnType<typeof useExpenseAutosave>["state"]["status"]["_tag"],
  setPendingBack: (pending: boolean) => void,
  setMode: (mode: "view" | "edit") => void,
  setBannerError: (error: string | null) => void,
) {
  useEffect(() => {
    if (!pendingBack) return;
    if (tag === "Saved" || tag === "Clean") {
      setPendingBack(false);
      setMode("view");
      setBannerError(null);
    } else if (tag !== "Dirty" && tag !== "Saving") {
      setPendingBack(false);
    }
  }, [pendingBack, setBannerError, setMode, setPendingBack, tag]);
}

interface ExpenseEditorCallbacks {
  readonly writable: boolean;
  readonly loadedDetail: ExpenseDetailData | null;
  readonly context: ExpenseActionContext;
  readonly formRef: { current: ExpenseFormState };
  readonly detailRef: { current: ExpenseDetailData | null };
  readonly autosave: ReturnType<typeof useExpenseAutosave>;
  readonly setForm: (form: ExpenseFormState) => void;
  readonly setFieldErrors: (errors: Readonly<Record<string, string>>) => void;
  readonly setBannerError: (error: string | null) => void;
  readonly setMode: (mode: "view" | "edit") => void;
  readonly setPendingBack: (pending: boolean) => void;
}

function useExpenseReload(params: ExpenseEditorCallbacks) {
  const { context, formRef, detailRef, setForm, setBannerError, setFieldErrors, autosave } = params;
  const reloadGeneration = useRef(0);
  const key = `${context.workspace.id}/${context.expenseId}`;
  const scope = useRef(key);
  useEffect(() => {
    scope.current = key;
    return () => {
      reloadGeneration.current += 1;
    };
  }, [key]);
  return useCallback(() => {
    const { api, workspace, expenseId, detailRemote, i18n } = context;
    if (expenseId === null || key !== scope.current) return;
    const generation = ++reloadGeneration.current;
    const original = formRef.current;
    runFeatureEffect(
      Effect.gen(function* () {
        const result = yield* fromMobilePromise(() =>
          api.store((store) =>
            store
              .get({
                collection: "expenses",
                workspaceId: workspace.id,
                id: expenseId,
                policy: "serverOnly",
              })
              .pipe(Effect.map((got) => got.value)),
          ),
        );
        if (generation !== reloadGeneration.current || original !== formRef.current) return;
        if (result._tag === "Err") {
          setBannerError(i18n.text(describeError(result.error).text));
          return;
        }
        const detail = decodeExpenseDetail(result.value);
        if (detail === null) return;
        const next = expenseFormFromDetail(detail);
        formRef.current = next;
        detailRef.current = detail;
        setForm(next);
        detailRemote.set(result.value);
        setFieldErrors({});
        setBannerError(null);
        autosave.markReloaded();
      }),
    );
  }, [autosave, context, detailRef, formRef, key, setBannerError, setFieldErrors, setForm]);
}

function useExpenseEditorCallbacks(params: ExpenseEditorCallbacks) {
  const {
    writable,
    loadedDetail,
    formRef,
    detailRef,
    autosave,
    setForm,
    setFieldErrors,
    setBannerError,
    setMode,
    setPendingBack,
  } = params;

  const onFieldChange = useCallback(
    (updater: ExpenseFormUpdater, input: AutosaveInput = "text") => {
      const next = updater(formRef.current);
      formRef.current = next;
      setForm(next);
      setFieldErrors(buildExpensePayload(next).errors);
      autosave.markDirty(input);
    },
    [autosave, formRef, setFieldErrors, setForm],
  );

  const startEdit = useCallback(() => {
    if (!writable) return;
    if (loadedDetail !== null) {
      const next = expenseFormFromDetail(loadedDetail);
      detailRef.current = loadedDetail;
      formRef.current = next;
      setForm(next);
    }
    setFieldErrors({});
    setBannerError(null);
    setPendingBack(false);
    autosave.markReloaded();
    setMode("edit");
  }, [
    autosave,
    detailRef,
    formRef,
    loadedDetail,
    setBannerError,
    setFieldErrors,
    setForm,
    setMode,
    setPendingBack,
    writable,
  ]);

  const reloadFromServer = useExpenseReload(params);

  const backFromEdit = useCallback(() => {
    const tag = autosave.state.status._tag;
    if (tag === "Dirty" || tag === "Saving") {
      setPendingBack(true);
      autosave.flush();
      return;
    }
    setPendingBack(false);
    setMode("view");
    setBannerError(null);
    autosave.markReloaded();
  }, [autosave, setBannerError, setMode, setPendingBack]);

  return { onFieldChange, startEdit, reloadFromServer, backFromEdit };
}

function useExpenseAutosave(params: {
  readonly context: ExpenseActionContext;
  readonly isNew: boolean;
  readonly runMutation: ReturnType<typeof useRequestMutation>;
  readonly formRef: { readonly current: ExpenseFormState };
  readonly detailRef: { current: ExpenseDetailData | null };
  readonly createdRef: { current: ExpenseDetailData | null };
  readonly setFieldErrors: (errors: Readonly<Record<string, string>>) => void;
  readonly setBannerError: (error: string | null) => void;
  readonly workspaceSlug: WorkspaceSummary["slug"];
}) {
  const {
    context,
    isNew,
    runMutation,
    formRef,
    detailRef,
    createdRef,
    setFieldErrors,
    setBannerError,
    workspaceSlug,
  } = params;
  const adapter = useMemo<WriteAdapter<ExpensePayload, ExpenseDetailData | null>>(
    () => ({
      write: (payload, isCurrent) => {
        if (isNew && createdRef.current === null) {
          return recordExpenseEffect(
            context,
            runMutation,
            createdRef,
            setFieldErrors,
            payload,
            isCurrent,
          );
        }
        const activeRef = isNew ? createdRef : detailRef;
        return editExpenseEffect(context, activeRef, setFieldErrors, payload, isCurrent);
      },
    }),
    [context, createdRef, detailRef, isNew, runMutation, setFieldErrors],
  );

  return useAutosave<ExpensePayload, ExpenseDetailData | null>({
    adapter,
    getPayload: () => buildExpensePayload(formRef.current).payload,
    validate: () => validateExpenseDraft(formRef.current, isNew),
    onConfirmed: (created) => {
      setFieldErrors({});
      setBannerError(null);
      if (isNew && created !== null && created !== undefined) {
        navigate(
          { _tag: "Expense", ws: workspaceSlug, id: created.id, mode: "edit" },
          { replace: true },
        );
      }
    },
  });
}

function validateExpenseDraft(form: ExpenseFormState, isNew: boolean) {
  if (isNew && !hasExpenseContent(form)) return { valid: false };
  return { valid: Rec.keys(buildExpensePayload(form).errors).length === 0 };
}

function hasExpenseContent(form: ExpenseFormState): boolean {
  return (
    Str.trim(form.supplierName) !== "" ||
    Str.trim(form.supplierIco) !== "" ||
    Str.trim(form.supplierDocumentNumber) !== "" ||
    Str.trim(form.total) !== "" ||
    Str.trim(form.category) !== "" ||
    Str.trim(form.note) !== "" ||
    form.vatRows.length > 0
  );
}

function useSyncExpenseForm(
  loadedDetail: ExpenseDetailData | null,
  mode: "view" | "edit",
  setForm: (form: ExpenseFormState) => void,
  detailRef: { current: ExpenseDetailData | null },
) {
  const formInitialized = useRef(false);
  useEffect(() => {
    if (loadedDetail !== null && (mode === "view" || !formInitialized.current)) {
      detailRef.current = loadedDetail;
      setForm(expenseFormFromDetail(loadedDetail));
      formInitialized.current = true;
    }
  }, [loadedDetail, mode, setForm, detailRef]);
}

function expenseFieldError(code: string | undefined, { t, local }: I18n): string | null {
  if (code === undefined) return null;
  if (code === "invalid_country") return t("expenses.editor.invalidCountry");
  if (code === "required") return t("common.state.required");
  if (code === "invalid_date")
    return local({
      cs: "Formát RRRR-MM-DD",
      en: "Use YYYY-MM-DD",
      pl: "Format RRRR-MM-DD",
      sk: "Formát RRRR-MM-DD",
      uk: "Формат РРРР-ММ-ДД",
      vi: "Định dạng YYYY-MM-DD",
    });
  if (code === "invalid_number")
    return local({
      cs: "Zadejte platné číslo",
      en: "Enter a valid number",
      pl: "Wpisz prawidłową liczbę",
      sk: "Zadajte platné číslo",
      uk: "Введіть коректне число",
      vi: "Nhập số hợp lệ",
    });
  if (code === "invalid_percent")
    return local({
      cs: "Zadejte 1 až 99 %",
      en: "Enter 1 to 99%",
      pl: "Wpisz od 1 do 99 %",
      sk: "Zadajte 1 až 99 %",
      uk: "Введіть від 1 до 99 %",
      vi: "Nhập từ 1 đến 99 %",
    });
  return code;
}

type ExpensePayload = ReturnType<typeof buildExpensePayload>["payload"];

function mapExpenseFieldErrors(
  i18n: I18n,
  setFieldErrors: (errors: Readonly<Record<string, string>>) => void,
  error: UiError,
) {
  const view = describeError(error);
  const mapped: Record<string, string> = {};
  for (const issue of view.issues) {
    const keyPath = Arr.join(Arr.map(issue.path, String), ".");
    if (keyPath !== "") mapped[keyPath] = i18n.text(issue.text);
  }
  setFieldErrors(mapped);
}

const recordExpenseEffect = Effect.fn("ExpenseDetail.record")(function* (
  context: ExpenseActionContext,
  runMutation: ReturnType<typeof useRequestMutation>,
  createdRef: { current: ExpenseDetailData | null },
  setFieldErrors: (errors: Readonly<Record<string, string>>) => void,
  payload: ExpensePayload,
  isCurrent: () => boolean,
): Effect.fn.Return<AutosaveAdapterResult<ExpenseDetailData | null>> {
  const result = yield* Effect.promise(() =>
    runMutation("expenses.record", payload, (client, key) =>
      client.expenses.record({
        params: { workspaceId: context.workspace.id },
        headers: idempotencyHeaders(key),
        payload,
      }),
    ),
  );
  if (result._tag === "Err") {
    if (isCurrent()) mapExpenseFieldErrors(context.i18n, setFieldErrors, result.error);
    return autosaveOutcomeFromError(result.error);
  }
  const created = decodeExpenseDetail(result.value);
  if (created === null) return { _tag: "Failed", error: UiError.unexpected() };
  createdRef.current = created;
  return { _tag: "Confirmed", value: created };
});

const editExpenseEffect = Effect.fn("ExpenseDetail.edit")(function* (
  context: ExpenseActionContext,
  detailRef: { current: ExpenseDetailData | null },
  setFieldErrors: (errors: Readonly<Record<string, string>>) => void,
  payload: ExpensePayload,
  isCurrent: () => boolean,
): Effect.fn.Return<AutosaveAdapterResult<ExpenseDetailData | null>> {
  const { workspace, expenseId, api, detailRemote } = context;
  const loadedDetail = detailRef.current;
  if (loadedDetail === null) {
    return { _tag: "Failed", error: UiError.unexpected() };
  }
  const targetId = expenseId ?? loadedDetail.id;
  const result = yield* Effect.promise(() =>
    api.run((client) =>
      client.expenses.edit({
        params: { workspaceId: workspace.id, expenseId: targetId },
        headers: ifMatchHeaders(loadedDetail.revision),
        payload,
      }),
    ),
  );
  if (result._tag === "Err") {
    if (isCurrent()) mapExpenseFieldErrors(context.i18n, setFieldErrors, result.error);
    return autosaveOutcomeFromError(result.error);
  }
  const updated = decodeExpenseDetail(result.value);
  if (updated !== null) detailRef.current = updated;
  if (isCurrent()) detailRemote.set(result.value);
  return { _tag: "Confirmed", value: null };
});

function useDeleteExpense(
  context: ExpenseMutationContext,
  loadedDetail: ExpenseDetailData | null,
  rejectedReceipts: ReturnType<typeof useRejectedReceipts>,
) {
  const {
    writable,
    workspace,
    i18n: { t, text },
    api,
    expenseId,
    overlay,
    setBannerError,
  } = context;
  const handleDeleteExpense = useCallback(
    () =>
      runFeatureEffect(
        Effect.gen(function* () {
          if (!writable || expenseId === null || loadedDetail === null) return;
          const confirmed = yield* fromMobilePromise(() =>
            overlay.confirm({
              title: t("expenses.detail.removeTitle"),
              body: t("expenses.detail.removeBody"),
              confirmLabel: t("common.action.delete"),
              cancelLabel: t("common.action.cancel"),
              destructive: true,
            }),
          );
          if (!confirmed) return;
          const res = yield* fromMobilePromise(() =>
            api.run((client) =>
              client.expenses.remove({
                params: { workspaceId: workspace.id, expenseId },
                headers: ifMatchHeaders(loadedDetail.revision),
              }),
            ),
          );
          if (res._tag === "Ok") {
            yield* fromMobilePromise(() => rejectedReceipts.clearAll().catch(() => undefined));
            overlay.toast(t("common.toast.deleted"));
            navigate({ _tag: "Expenses", ws: workspace.slug, query: {} }, { replace: true });
          } else {
            setBannerError(text(describeError(res.error).text));
          }
        }),
      ),
    [
      api,
      expenseId,
      loadedDetail,
      overlay,
      rejectedReceipts,
      setBannerError,
      t,
      text,
      workspace,
      writable,
    ],
  );
  return handleDeleteExpense;
}

function useExpensePayments(
  context: ExpenseMutationContext,
  paymentsRemote: Pick<RemoteHandle<unknown>, "reload">,
) {
  const { writable, workspace } = context;
  const runPayment = usePaymentMutation(workspace.id);
  const [showPaymentForm, setShowPaymentForm] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState<string>(() => todayIsoDate());
  const [payMethod, setPayMethod] = useState<PaymentMethod>("bank_transfer");
  const [payNote, setPayNote] = useState("");
  const [payBusy, setPayBusy] = useState(false);
  const [removeReason, setRemoveReason] = useState("");

  const openPaymentEditor = useCallback(
    (detail: ExpenseDetailData) => {
      if (!writable) return;
      setPayAmount(remainingAmount(detail) ?? detail.total ?? "");
      setPayDate(todayIsoDate());
      setPayMethod("bank_transfer");
      setPayNote("");
      setShowPaymentForm(true);
    },
    [writable],
  );

  const handleRecordPayment = recordExpensePaymentHandler(context, paymentsRemote, {
    payAmount,
    payDate,
    payMethod,
    payNote,
    payBusy,
    setPayBusy,
    setShowPaymentForm,
    runPayment,
  });
  const handleRemovePayment = useRemoveExpensePayment(
    context,
    paymentsRemote,
    removeReason,
    setRemoveReason,
  );

  return {
    showPaymentForm,
    setShowPaymentForm,
    payAmount,
    setPayAmount,
    payDate,
    setPayDate,
    payMethod,
    setPayMethod,
    payNote,
    setPayNote,
    payBusy,
    openPaymentEditor,
    handleRecordPayment,
    handleRemovePayment,
  };
}

interface RecordExpensePaymentOptions {
  readonly payAmount: string;
  readonly payDate: string;
  readonly payMethod: PaymentMethod;
  readonly payNote: string;
  readonly payBusy: boolean;
  readonly setPayBusy: (busy: boolean) => void;
  readonly setShowPaymentForm: (show: boolean) => void;
  readonly runPayment: ReturnType<typeof usePaymentMutation>;
}

function paymentPayload(
  expenseId: ExpenseId,
  currency: ExpenseDetailData["currency"],
  options: RecordExpensePaymentOptions,
) {
  const cleanedAmount = Str.replace(",", ".")(Str.replace(/\s+/g, "")(Str.trim(options.payAmount)));
  const amount = BigDecimal.fromString(cleanedAmount);
  if (cleanedAmount !== "" && Option.isNone(amount)) return { _tag: "InvalidAmount" } as const;
  const paidOn = Str.trim(options.payDate);
  if (paidOn !== "" && parseIsoDate(paidOn) === undefined) return { _tag: "InvalidDate" } as const;
  const payload: Types.Mutable<RecordPaymentInput> = {
    target: { expense: expenseId },
    method: options.payMethod,
  };
  if (cleanedAmount !== "" && Option.isSome(amount) && currency !== null)
    payload.amount = MoneyMath.make(amount.value, currency);
  if (paidOn !== "") payload.paidOn = IsoDate.make(paidOn);
  const note = Str.trim(options.payNote);
  if (note !== "") payload.note = note;
  return { _tag: "Valid", payload } as const;
}

function recordExpensePaymentHandler(
  context: ExpenseMutationContext,
  paymentsRemote: Pick<RemoteHandle<unknown>, "reload">,
  options: RecordExpensePaymentOptions,
) {
  return (detail: ExpenseDetailData) =>
    runFeatureEffect(recordExpensePayment(context, paymentsRemote, options, detail));
}

const recordExpensePayment = Effect.fn("ExpenseDetail.recordPayment")(function* (
  context: ExpenseMutationContext,
  paymentsRemote: Pick<RemoteHandle<unknown>, "reload">,
  options: RecordExpensePaymentOptions,
  detail: ExpenseDetailData,
) {
  const {
    writable,
    expenseId,
    setBannerError,
    i18n: { local },
  } = context;
  if (!writable || expenseId === null || options.payBusy) return;
  setBannerError(null);
  const result = paymentPayload(expenseId, detail.currency, options);
  switch (result._tag) {
    case "InvalidAmount":
      setBannerError(
        local({
          cs: "Zadejte platnou částku.",
          en: "Enter a valid payment amount.",
          pl: "Wpisz prawidłową kwotę płatności.",
          sk: "Zadajte platnú sumu platby.",
          uk: "Введіть коректну суму платежу.",
          vi: "Nhập số tiền thanh toán hợp lệ.",
        }),
      );
      return;
    case "InvalidDate":
      setBannerError(
        local({
          cs: "Použijte datum RRRR-MM-DD.",
          en: "Use YYYY-MM-DD date format.",
          pl: "Użyj formatu daty RRRR-MM-DD.",
          sk: "Použite formát dátumu RRRR-MM-DD.",
          uk: "Використовуйте формат дати РРРР-ММ-ДД.",
          vi: "Dùng định dạng ngày YYYY-MM-DD.",
        }),
      );
      return;
    case "Valid":
      yield* submitExpensePayment(
        context,
        paymentsRemote,
        options,
        expenseId,
        detail.revision,
        result.payload,
      );
  }
});

const submitExpensePayment = Effect.fn("ExpenseDetail.submitPayment")(function* (
  context: ExpenseMutationContext,
  paymentsRemote: Pick<RemoteHandle<unknown>, "reload">,
  options: RecordExpensePaymentOptions,
  expenseId: ExpenseId,
  revision: number,
  payload: RecordPaymentInput,
) {
  const {
    workspace,
    i18n: { t, text },
    overlay,
    detailRemote,
    setBannerError,
  } = context;
  options.setPayBusy(true);
  const response = yield* fromMobilePromise(() =>
    options.runPayment(`payments.record:expense:${expenseId}`, payload, (client, key) =>
      client.payments.record({
        params: { workspaceId: workspace.id },
        headers: { ...idempotencyHeaders(key), ...ifMatchHeaders(revision) },
        payload,
      }),
    ),
  );
  options.setPayBusy(false);
  if (response._tag === "Err") {
    setBannerError(text(describeError(response.error).text));
    return;
  }
  options.setShowPaymentForm(false);
  detailRemote.reload();
  paymentsRemote.reload();
  overlay.toast(t("common.toast.saved"));
});

const removePaymentCopy = {
  title: {
    cs: "Odebrat platbu?",
    en: "Remove payment?",
    pl: "Usunąć płatność?",
    sk: "Odobrať platbu?",
    uk: "Видалити платіж?",
    vi: "Xóa khoản thanh toán?",
  },
  defaultReason: {
    cs: "Odebráno z mobilní aplikace",
    en: "Removed from mobile app",
    pl: "Usunięto w aplikacji mobilnej",
    sk: "Odobrané v mobilnej aplikácii",
    uk: "Видалено в мобільному застосунку",
    vi: "Đã xóa trên ứng dụng di động",
  },
} satisfies Readonly<Record<string, LocalCopy>>;

function paymentRemovalReason(input: string, local: I18n["local"]) {
  const reason = Str.trim(input);
  return reason === "" ? local(removePaymentCopy.defaultReason) : reason;
}

function useRemoveExpensePayment(
  context: ExpenseMutationContext,
  paymentsRemote: Pick<RemoteHandle<unknown>, "reload">,
  removeReason: string,
  setRemoveReason: (reason: string) => void,
) {
  const {
    expenseId,
    writable,
    workspace,
    i18n: { t, text, local },
    api,
    detailRemote,
    overlay,
    setBannerError,
  } = context;
  const handleRemovePayment = useCallback(
    (paymentId: PaymentId) =>
      runFeatureEffect(
        Effect.gen(function* () {
          if (!writable || expenseId === null) return;
          const confirmed = yield* fromMobilePromise(() =>
            overlay.confirm({
              title: local(removePaymentCopy.title),
              body: t("common.confirm.reasonLabel"),
              confirmLabel: t("common.action.remove"),
              cancelLabel: t("common.action.cancel"),
              destructive: true,
            }),
          );
          if (!confirmed) return;
          const reason = paymentRemovalReason(removeReason, local);
          const res = yield* fromMobilePromise(() =>
            api.run((client) =>
              client.payments.remove({
                target: { expense: expenseId },
                params: { workspaceId: workspace.id, paymentId },
                payload: { reason },
              }),
            ),
          );
          if (res._tag === "Ok") {
            setRemoveReason("");
            detailRemote.reload();
            paymentsRemote.reload();
            overlay.toast(t("common.toast.deleted"));
          } else {
            setBannerError(text(describeError(res.error).text));
          }
        }),
      ),
    [
      api,
      detailRemote,
      expenseId,
      local,
      overlay,
      paymentsRemote,
      removeReason,
      t,
      text,
      workspace.id,
      writable,
      setBannerError,
      setRemoveReason,
    ],
  );
  return handleRemovePayment;
}

function useExpenseAttachments(context: ExpenseMutationContext, picker: ReceiptPicker) {
  const transfer = useTransfer();
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [transferBusyId, setTransferBusyId] = useState<string | null>(null);

  const handleAttachmentAction = useAttachmentAction(context, transfer, setTransferBusyId);
  const handleDetachAttachment = useDetachAttachment(context);
  const handleAddAttachment = addExpenseAttachmentHandler(
    context,
    picker,
    transfer,
    setUploading,
    setUploadProgress,
  );

  return {
    uploading,
    uploadProgress,
    transferBusyId,
    handleAttachmentAction,
    handleDetachAttachment,
    handleAddAttachment,
  };
}

function useAttachmentAction(
  context: ExpenseMutationContext,
  transfer: ReturnType<typeof useTransfer>,
  setTransferBusyId: (id: string | null) => void,
) {
  const {
    expenseId,
    workspace,
    i18n: { text },
    setBannerError,
  } = context;
  const handleAttachmentAction = useCallback(
    (att: ExpenseAttachmentData, action: "open" | "share") =>
      runFeatureEffect(
        Effect.gen(function* () {
          if (expenseId === null) return;
          setBannerError(null);
          setTransferBusyId(att.id);
          const dl = yield* fromMobilePromise(() =>
            transfer.download({
              path: `/workspaces/${workspace.id}/expenses/${expenseId}/attachments/${att.id}`,
              query: { disposition: action === "open" ? "inline" : "attachment" },
              filename: att.name,
              contentType: att.contentType,
            }),
          );
          if (dl._tag === "Err") {
            setTransferBusyId(null);
            setBannerError(text(describeError(dl.error).text));
            return;
          }
          const next =
            action === "open"
              ? yield* fromMobilePromise(() => transfer.open(dl.value))
              : yield* fromMobilePromise(() => transfer.share(dl.value));
          setTransferBusyId(null);
          if (next._tag === "Err") {
            setBannerError(text(describeError(next.error).text));
          }
        }),
      ),
    [expenseId, setBannerError, setTransferBusyId, text, transfer, workspace.id],
  );

  return handleAttachmentAction;
}

function useDetachAttachment(context: ExpenseMutationContext) {
  const {
    writable,
    expenseId,
    workspace,
    i18n: { t, text },
    api,
    detailRemote,
    overlay,
    setBannerError,
  } = context;
  const handleDetachAttachment = useCallback(
    (att: ExpenseAttachmentData) =>
      runFeatureEffect(
        Effect.gen(function* () {
          if (!writable || expenseId === null) return;
          const confirmed = yield* fromMobilePromise(() =>
            overlay.confirm({
              title: t("expenses.attachmentViewer.detachTitle"),
              body: att.name,
              confirmLabel: t("common.action.remove"),
              cancelLabel: t("common.action.cancel"),
              destructive: true,
            }),
          );
          if (!confirmed) return;
          const res = yield* fromMobilePromise(() =>
            api.run((client) =>
              client.expenses.detach({
                params: { workspaceId: workspace.id, expenseId, attachmentId: att.id },
              }),
            ),
          );
          if (res._tag === "Ok") {
            detailRemote.reload();
            overlay.toast(t("common.toast.deleted"));
          } else {
            setBannerError(text(describeError(res.error).text));
          }
        }),
      ),
    [api, detailRemote, expenseId, overlay, setBannerError, t, text, workspace.id, writable],
  );

  return handleDetachAttachment;
}

function addExpenseAttachmentHandler(
  context: ExpenseMutationContext,
  picker: ReceiptPicker,
  transfer: ReturnType<typeof useTransfer>,
  setUploading: (uploading: boolean) => void,
  setUploadProgress: (percent: number) => void,
) {
  return () =>
    runFeatureEffect(
      addExpenseAttachment(context, picker, transfer, setUploading, setUploadProgress),
    );
}

const addExpenseAttachment = Effect.fn("ExpenseDetail.addAttachment")(function* (
  context: ExpenseMutationContext,
  picker: ReceiptPicker,
  transfer: ReturnType<typeof useTransfer>,
  setUploading: (uploading: boolean) => void,
  setUploadProgress: (percent: number) => void,
) {
  const {
    writable,
    expenseId,
    i18n: { t },
    detailRemote,
    setBannerError,
  } = context;
  if (!writable || expenseId === null) return;
  setBannerError(null);
  const picked = yield* fromMobilePromise(() => picker.pickDocument());
  switch (picked._tag) {
    case "Cancelled":
      return;
    case "PermissionDenied":
      setBannerError(t("expenses.capture.cameraDenied"));
      return;
    case "Error":
      setBannerError(picked.message);
      return;
    case "Picked":
      setUploading(true);
      setUploadProgress(0);
      for (const file of picked.files) {
        yield* uploadExpenseAttachment(context, transfer, expenseId, file, setUploadProgress);
      }
      setUploading(false);
      detailRemote.reload();
  }
});

const uploadExpenseAttachment = Effect.fn("ExpenseDetail.uploadAttachment")(function* (
  context: ExpenseMutationContext,
  transfer: ReturnType<typeof useTransfer>,
  expenseId: ExpenseId,
  file: LocalFile,
  setUploadProgress: (percent: number) => void,
) {
  const {
    workspace,
    i18n: { t, local, text },
    setBannerError,
  } = context;
  const invalid = validateAttachmentFile(file);
  if (invalid !== null) {
    setBannerError(
      invalid === "too_large"
        ? local({
            cs: "Soubor je větší než 20 MB.",
            en: "File exceeds 20 MB limit.",
            pl: "Plik jest większy niż 20 MB.",
            sk: "Súbor je väčší ako 20 MB.",
            uk: "Файл більший за 20 МБ.",
            vi: "Tệp lớn hơn 20 MB.",
          })
        : t("expenses.attachmentViewer.allowedTypes", { types: "PDF, JPEG, PNG, HEIC" }),
    );
    return;
  }
  const uploaded = yield* fromMobilePromise(() =>
    transfer.upload({
      path: `/workspaces/${workspace.id}/expenses/${expenseId}/attachments`,
      file,
      onProgress: (p) => setUploadProgress(Math.round(p * 100)),
    }),
  );
  if (uploaded._tag === "Err") setBannerError(text(describeError(uploaded.error).text));
});
