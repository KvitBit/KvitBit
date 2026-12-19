import type { ExpenseId } from "@kvitbit/domain/contract";
import { describeError, type UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import Camera from "lucide-react-native/icons/camera";
import FileText from "lucide-react-native/icons/file-text";
import ImageIcon from "lucide-react-native/icons/image";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Trash2 from "lucide-react-native/icons/trash";
import Upload from "lucide-react-native/icons/upload";
import { type RefObject, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import type { I18n, LocalCopy } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { fromMobilePromise } from "../../runtime/request-intent";
import {
  Badge,
  Banner,
  Button,
  Card,
  CurrencySelect,
  IconButton,
  Screen,
  Section,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { runFeatureEffect, runFeatureSync } from "../ui-effect";
import { captureIssueText } from "./capture-feedback";
import { type CaptureFailure, type CaptureFile, encodeCaptureJournal } from "./capture-journal";
import { defaultReceiptPicker, type PickerOutcome, type ReceiptPicker } from "./capture-picker";
import {
  type CaptureAccess,
  type CaptureFields,
  type CaptureJob,
  canRetryCapture,
} from "./capture-queue";
import { type CaptureQueueInstance, useCaptureQueue } from "./capture-queue-instance";
import { InAppCameraHost } from "./in-app-camera-view";
import { formatBytes } from "./model";
import { useCaptureAccess, useCaptureNetwork } from "./use-expense-capture";

interface CaptureScreenProps {
  readonly picker?: ReceiptPicker;
  readonly targetExpenseId?: ExpenseId;
  readonly captureId?: string;
}

const initialFields: CaptureFields = { supplierName: "", total: "", currency: "CZK", note: "" };

export function ExpenseCaptureScreen(props: CaptureScreenProps) {
  const { current } = useCaptureAccess();
  const { t } = useI18n();
  if (current === null) {
    return (
      <Screen title={t("expenses.capture.title")} back>
        <Banner text={t("error.forbidden")} />
      </Screen>
    );
  }
  const { principalId, workspaceId } = current.scope;
  return (
    <CaptureForm
      key={runFeatureSync(
        encodeCaptureJournal([
          principalId,
          workspaceId,
          props.targetExpenseId ?? null,
          props.captureId ?? null,
        ]),
      )}
      {...props}
      access={current}
    />
  );
}

function CaptureForm(props: CaptureScreenProps & { readonly access: CaptureAccess }) {
  const { access, targetExpenseId = null } = props;
  const picker = props.picker ?? defaultReceiptPicker;
  const i18n = useI18n();
  const { t } = i18n;
  const queue = useCaptureQueue();
  const network = useCaptureNetwork();
  const overlay = useOverlay();
  const [captureId, setCaptureId] = useState(props.captureId);
  const [jobs, setJobs] = useState<readonly CaptureJob[]>([]);
  const [fields, setFields] = useState(initialFields);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const busy = useRef(false);
  const [progress, setProgress] = useState<CaptureProgress | null>(null);
  useCaptureJobs(queue, access, t, setJobs, setBannerError);
  const job = findCaptureJob(jobs, targetExpenseId, captureId);
  const failure = job?.submission?.failure;
  const submitted = job?.submission !== undefined;
  const visibleFields = job?.submission?.fields ?? fields;
  const actions = {
    queue,
    access,
    targetExpenseId,
    captureId,
    setCaptureId,
    job,
    fields,
    submitted,
    busy,
    setBannerError,
    setSubmitting,
    setProgress,
    network,
    overlay,
    i18n,
  };
  const canUpload = job !== undefined && canRetryCapture(job);
  return (
    <Screen
      title={t("expenses.capture.title")}
      back
      footer={
        <CaptureFooter
          failure={failure}
          submitting={submitting}
          disabled={!canUpload}
          onUpload={() => runFeatureEffect(uploadCapture(actions))}
        />
      }
    >
      <CaptureFailureNotice
        failure={failure}
        bannerError={bannerError}
        onDiscard={() => runFeatureEffect(discardCapture(actions))}
      />
      {!submitted && (
        <CapturePickerButtons
          picker={picker}
          pick={(open) => runFeatureEffect(pickReceipts(actions, open))}
        />
      )}
      {job !== undefined && (
        <CapturePages
          job={job}
          progress={progress}
          onRemove={(key) => removeCaptureFile(actions, job.key, key)}
        />
      )}
      <InAppCameraHost />
      {targetExpenseId === null && (
        <CaptureQuickDetails
          visibleFields={visibleFields}
          submitted={submitted}
          updateField={(key, value) => {
            if (!(submitted || busy.current))
              setFields((previous) => ({ ...previous, [key]: value }));
          }}
        />
      )}
    </Screen>
  );
}

function findCaptureJob(
  jobs: readonly CaptureJob[],
  targetExpenseId: ExpenseId | null,
  captureId: string | undefined,
) {
  const job = Option.getOrUndefined(
    Arr.findFirst(
      jobs,
      (item) =>
        item.targetExpenseId === targetExpenseId &&
        item.done !== true &&
        (captureId === undefined || item.key === captureId),
    ),
  );
  return job;
}

function useCaptureJobs(
  queue: CaptureQueueInstance,
  access: CaptureAccess,
  t: I18n["t"],
  setJobs: (jobs: readonly CaptureJob[]) => void,
  setBannerError: (error: string) => void,
) {
  useEffect(() => {
    let active = true;
    const refresh = () =>
      runFeatureEffect(
        fromMobilePromise(() => queue.load(access.scope)).pipe(
          Effect.match({
            onSuccess: (loaded) => {
              if (active) setJobs(loaded);
            },
            onFailure: () => {
              if (active) setBannerError(t("error.unknown"));
            },
          }),
        ),
      );
    const unsubscribe = queue.subscribe((scope) => {
      if (
        scope.workspaceId === access.scope.workspaceId &&
        scope.principalId === access.scope.principalId
      ) {
        refresh();
      }
    });
    refresh();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [queue, access, setBannerError, setJobs, t]);
}

interface CaptureProgress {
  readonly key: string;
  readonly percent: number;
}

interface CaptureFormActions {
  readonly queue: CaptureQueueInstance;
  readonly access: CaptureAccess;
  readonly targetExpenseId: ExpenseId | null;
  readonly captureId: string | undefined;
  readonly setCaptureId: (captureId: string | undefined) => void;
  readonly job: CaptureJob | undefined;
  readonly fields: CaptureFields;
  readonly submitted: boolean;
  readonly busy: RefObject<boolean>;
  readonly setBannerError: (error: string | null) => void;
  readonly setSubmitting: (submitting: boolean) => void;
  readonly setProgress: (progress: CaptureProgress | null) => void;
  readonly network: ReturnType<typeof useCaptureNetwork>;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly i18n: I18n;
}

const pickReceipts = Effect.fn("ExpenseCapture.pick")(function* (
  actions: CaptureFormActions,
  open: () => Promise<PickerOutcome>,
) {
  const {
    access,
    submitted,
    busy,
    setBannerError,
    i18n: { t },
  } = actions;
  if (!access.canWrite() || submitted || busy.current) return;
  busy.current = true;
  setBannerError(null);
  yield* stagePickedReceipts(actions, open).pipe(
    Effect.orElseSucceed(() => setBannerError(t("error.unknown"))),
    Effect.ensuring(
      Effect.sync(() => {
        busy.current = false;
      }),
    ),
  );
});

const stagePickedReceipts = Effect.fn("ExpenseCapture.stage")(function* (
  actions: CaptureFormActions,
  open: () => Promise<PickerOutcome>,
) {
  const { access, setBannerError, targetExpenseId, captureId, setCaptureId, i18n } = actions;
  const outcome = yield* fromMobilePromise(open);
  if (!access.canWrite()) return;
  switch (outcome._tag) {
    case "Cancelled":
      return;
    case "PermissionDenied":
      setBannerError(i18n.t("expenses.capture.cameraDenied"));
      return;
    case "Error":
      setBannerError(outcome.message);
      return;
    case "Picked": {
      const result = yield* fromMobilePromise(() =>
        actions.queue.stage(access, targetExpenseId, outcome.files),
      );
      if (captureId !== undefined && result.job !== undefined) setCaptureId(result.job.key);
      for (const issue of result.issues) setBannerError(captureIssueText(i18n)(issue));
    }
  }
});

const uploadCapture = Effect.fn("ExpenseCapture.uploadAll")(function* (
  actions: CaptureFormActions,
) {
  const {
    access,
    busy,
    job,
    setBannerError,
    setSubmitting,
    setProgress,
    i18n: { t },
  } = actions;
  if (!access.canWrite() || busy.current || job === undefined || !canRetryCapture(job)) return;
  busy.current = true;
  setBannerError(null);
  setSubmitting(true);
  yield* submitCapture(actions, job.key).pipe(
    Effect.orElseSucceed(() => setBannerError(t("error.unknown"))),
    Effect.ensuring(
      Effect.sync(() => {
        setProgress(null);
        setSubmitting(false);
        busy.current = false;
      }),
    ),
  );
});

const submitCapture = Effect.fn("ExpenseCapture.submit")(function* (
  actions: CaptureFormActions,
  jobKey: string,
) {
  const {
    access,
    network,
    fields,
    setProgress,
    overlay,
    i18n: { t },
  } = actions;
  const result = yield* fromMobilePromise(() =>
    actions.queue.submit(access, network, jobKey, fields, (key, value) =>
      setProgress({ key, percent: Math.round(value * 100) }),
    ),
  );
  if (result?.done !== true || result.expenseId === null || !access.canWrite()) return;
  const rejected = Arr.some(result.files, (receipt) => receipt.result?.kind === "rejected");
  overlay.toast(t(rejected ? "error.invalid" : "common.toast.saved"));
  navigate(
    { _tag: "Expense", ws: access.scope.workspaceSlug, id: result.expenseId, mode: "edit" },
    { replace: true },
  );
});

const discardCaptureCopy = {
  title: {
    cs: "Odstranit místní kopie?",
    en: "Discard local copies?",
    pl: "Usunąć kopie lokalne?",
    sk: "Odstrániť lokálne kópie?",
    uk: "Видалити локальні копії?",
    vi: "Xóa các bản sao cục bộ?",
  },
  body: {
    cs: "Přijaté účtenky budou z tohoto zařízení odstraněny.",
    en: "The queued receipts will be removed from this device.",
    pl: "Paragony w kolejce zostaną usunięte z tego urządzenia.",
    sk: "Účtenky v poradí sa z tohto zariadenia odstránia.",
    uk: "Чеки в черзі буде видалено з цього пристрою.",
    vi: "Các biên lai đang chờ sẽ bị xóa khỏi thiết bị này.",
  },
} satisfies Readonly<Record<string, LocalCopy>>;

const discardCapture = Effect.fn("ExpenseCapture.discard")(function* (actions: CaptureFormActions) {
  const {
    access,
    job,
    busy,
    overlay,
    setCaptureId,
    setBannerError,
    i18n: { t, local },
  } = actions;
  if (!access.canWrite() || job === undefined || busy.current) return;
  const confirmed = yield* fromMobilePromise(() =>
    overlay.confirm({
      title: local(discardCaptureCopy.title),
      body: local(discardCaptureCopy.body),
      confirmLabel: t("common.action.discard"),
      cancelLabel: t("common.action.cancel"),
      destructive: true,
    }),
  );
  if (!(confirmed && access.canWrite())) return;
  yield* fromMobilePromise(() => actions.queue.discard(access, job.key)).pipe(
    Effect.match({
      onFailure: () => setBannerError(t("error.unknown")),
      onSuccess: () => {
        setCaptureId(undefined);
        setBannerError(null);
      },
    }),
  );
});

function removeCaptureFile(actions: CaptureFormActions, jobKey: string, fileKey: string) {
  const {
    access,
    busy,
    setBannerError,
    i18n: { t },
  } = actions;
  if (!access.canWrite() || busy.current) return;
  actions.queue.remove(access, jobKey, fileKey).catch(() => setBannerError(t("error.unknown")));
}

function CaptureFooter({
  failure,
  submitting,
  disabled,
  onUpload,
}: {
  readonly failure: CaptureFailure | undefined;
  readonly submitting: boolean;
  readonly disabled: boolean;
  readonly onUpload: () => void;
}) {
  const { t } = useI18n();
  const retry = failure !== undefined;
  return (
    <Button
      icon={retry ? RefreshCw : Upload}
      label={t(retry ? "common.action.retry" : "common.action.upload")}
      busy={submitting}
      disabled={disabled}
      onPress={onUpload}
      testID="capture-upload-btn"
    />
  );
}

function CaptureFailureNotice({
  failure,
  bannerError,
  onDiscard,
}: {
  readonly failure: CaptureFailure | undefined;
  readonly bannerError: string | null;
  readonly onDiscard: () => void;
}) {
  const i18n = useI18n();
  const shownError = bannerError ?? captureFailureText(failure, i18n);
  return (
    <>
      {shownError !== null && <Banner text={shownError} />}
      {(failure?.kind === "blocked" || failure?.kind === "expired") && (
        <Button kind="text" label={i18n.t("common.action.discard")} onPress={onDiscard} />
      )}
    </>
  );
}

function captureFailureText(failure: CaptureFailure | undefined, { local, text }: I18n) {
  if (failure === undefined) return null;
  if (failure.kind === "expired")
    return local({
      cs: "Uložení se nepodařilo potvrdit. Zkontrolujte, zda už je výdaj v seznamu.",
      en: "We couldn't confirm the save. Check your Expenses list for this receipt.",
      pl: "Nie udało się potwierdzić zapisu. Sprawdź, czy ten paragon jest już na liście wydatków.",
      sk: "Uloženie sa nepodarilo potvrdiť. Skontrolujte, či už je účtenka v zozname nákladov.",
      uk: "Не вдалося підтвердити збереження. Перевірте, чи є цей чек у списку витрат.",
      vi: "Không thể xác nhận đã lưu. Hãy kiểm tra xem biên lai này đã có trong danh sách Chi phí chưa.",
    });
  return text(describeError(failure.error).text);
}

function CapturePickerButtons({
  picker,
  pick,
}: {
  readonly picker: ReceiptPicker;
  readonly pick: (open: () => Promise<PickerOutcome>) => void;
}) {
  const { t } = useI18n();
  return (
    <Card>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("expenses.capture.edgeHint")}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <Button
          icon={Camera}
          label={t("expenses.capture.takePhoto")}
          onPress={() => pick(picker.takePhoto)}
          testID="capture-camera-btn"
        />
        <Button
          kind="tonal"
          icon={ImageIcon}
          label={t("expenses.capture.gallery")}
          onPress={() => pick(picker.pickFromGallery)}
          testID="capture-gallery-btn"
        />
        <Button
          kind="outlined"
          icon={FileText}
          label={t("expenses.capture.files")}
          onPress={() => pick(picker.pickDocument)}
          testID="capture-file-btn"
        />
      </View>
    </Card>
  );
}

function CapturePages({
  job,
  progress,
  onRemove,
}: {
  readonly job: CaptureJob;
  readonly progress: CaptureProgress | null;
  readonly onRemove: (key: string) => void;
}) {
  const { t } = useI18n();
  return (
    <Section title={t("expenses.capture.pages", { count: job.files.length })}>
      {Arr.map(job.files, (item) => (
        <CapturePage
          key={item.key}
          item={item}
          progress={progress?.key === item.key ? progress.percent : null}
          submission={job.submission}
          onRemove={() => onRemove(item.key)}
        />
      ))}
    </Section>
  );
}

function capturePageState(
  item: CaptureFile,
  progress: number | null,
  failure: CaptureFailure | undefined,
) {
  if (item.result?.kind === "uploaded") return "done";
  if (item.result?.kind === "rejected") return "failed";
  if (progress !== null) return "uploading";
  return failure === undefined ? "queued" : "blocked";
}

function CapturePage({
  item,
  progress,
  submission,
  onRemove,
}: {
  readonly item: CaptureFile;
  readonly progress: number | null;
  readonly submission: CaptureJob["submission"];
  readonly onRemove: () => void;
}) {
  const { t } = useI18n();
  const state = capturePageState(item, progress, submission?.failure);
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <View className="flex-1">
          <Text variant="row" numberOfLines={1}>
            {item.file.name}
          </Text>
          <Text variant="meta" color="onSurfaceVariant">
            {item.file.contentType} · {formatBytes(item.file.size)}
          </Text>
          <CapturePageStatus
            progress={progress}
            error={item.result?.kind === "rejected" ? item.result.error : null}
          />
        </View>
        <CapturePageBadge state={state} />
        {submission === undefined && (
          <IconButton icon={Trash2} label={t("common.action.remove")} onPress={onRemove} />
        )}
      </View>
    </Card>
  );
}

function CapturePageBadge({ state }: { readonly state: ReturnType<typeof capturePageState> }) {
  const { t } = useI18n();
  let tone: "success" | "danger" | "info" = "info";
  if (state === "done") tone = "success";
  else if (state === "failed") tone = "danger";
  return <Badge label={t(`enum.captureJob.${state}`)} tone={tone} />;
}

function CapturePageStatus({
  progress,
  error,
}: {
  readonly progress: number | null;
  readonly error: UiError | null;
}) {
  const { t, text } = useI18n();
  return (
    <>
      {progress !== null && (
        <Text variant="meta" color="primary">
          {t("common.state.uploadingPercent", { percent: progress })}
        </Text>
      )}
      {error !== null && (
        <Text variant="bodySmall" color="error">
          {capturePageError(error, text)}
        </Text>
      )}
    </>
  );
}

function capturePageError(error: UiError, text: I18n["text"]) {
  const view = describeError(error);
  return view.issues.length > 0
    ? Arr.join(
        Arr.map(view.issues, (issue) => text(issue.text)),
        " · ",
      )
    : text(view.text);
}

function CaptureQuickDetails({
  visibleFields,
  submitted,
  updateField,
}: {
  readonly visibleFields: CaptureFields;
  readonly submitted: boolean;
  readonly updateField: (field: keyof CaptureFields, value: string) => void;
}) {
  const { t, local } = useI18n();
  return (
    <Section
      title={local({
        cs: "Rychlé údaje (nepovinné)",
        en: "Quick details (optional)",
        pl: "Podstawowe dane (opcjonalnie)",
        sk: "Rýchle údaje (nepovinné)",
        uk: "Основні дані (необов’язково)",
        vi: "Thông tin nhanh (không bắt buộc)",
      })}
    >
      <TextField
        label={t("expenses.editor.supplier")}
        value={visibleFields.supplierName}
        disabled={submitted}
        onChangeText={(value) => updateField("supplierName", value)}
      />
      {submitted ? (
        <Text>{visibleFields.currency}</Text>
      ) : (
        <CurrencySelect
          label={t("common.field.currency")}
          value={visibleFields.currency}
          onChange={(value) => updateField("currency", value)}
        />
      )}
      <TextField
        label={t("expenses.editor.gross")}
        keyboardType="decimal-pad"
        value={visibleFields.total}
        disabled={submitted}
        onChangeText={(value) => updateField("total", value)}
      />
      <TextField
        label={t("common.field.note")}
        value={visibleFields.note}
        disabled={submitted}
        onChangeText={(value) => updateField("note", value)}
      />
    </Section>
  );
}
