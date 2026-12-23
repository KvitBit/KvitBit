import { ExportId, type ExportJobView, type WorkspaceId } from "@kvitbit/domain/contract";
import {
  type ApiResult,
  describeError,
  idempotencyHeaders,
  type UiError,
} from "@kvitbit/ui-port/api";
import { formatDateTime } from "@kvitbit/ui-port/format";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import Archive from "lucide-react-native/icons/archive";
import Download from "lucide-react-native/icons/download";
import { useCallback, useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { type KeyValueStorage, useKeyValueStorage } from "../../platform/key-value-storage";
import { useTransfer } from "../../platform/transfer";
import { useApi } from "../../runtime/api-runtime";
import { Banner, Button, Card, Text, useOverlay } from "../../ui";
import { useRequestMutation } from "../shared/request-mutation";
import { runFeatureCallback, runFeatureEffect } from "../shared/ui-effect";
import { buildDataExportDownload, EXPORT_POLL_INTERVAL, pendingExportSlot } from "./model";

type ExportState =
  | { readonly _tag: "Restoring" }
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Starting" }
  | { readonly _tag: "Running"; readonly id: ExportId }
  | { readonly _tag: "Ready"; readonly job: ExportJobView; readonly downloading: boolean }
  | { readonly _tag: "Failed" };

const fromJob = (job: ExportJobView): ExportState => {
  if (job.status === "ready") return { _tag: "Ready", job, downloading: false };
  if (job.status === "failed") return { _tag: "Failed" };
  return { _tag: "Running", id: job.id };
};

const decodeExportId = Schema.decodeUnknownOption(ExportId);

const readExportId = (storage: KeyValueStorage, slot: string) =>
  storage.get(slot).pipe(
    Effect.map((raw) => raw.pipe(Option.flatMap(decodeExportId), Option.getOrNull)),
    Effect.orElseSucceed(() => null),
  );

const writeExportId = (storage: KeyValueStorage, slot: string, id: string) =>
  Effect.ignore(storage.set(slot, id));

const clearExportId = (storage: KeyValueStorage, slot: string) =>
  Effect.ignore(storage.remove(slot));

type PollStep = "running" | "settled";
type ExportSetters = {
  readonly setState: (state: ExportState) => void;
  readonly setError: (error: UiError | null) => void;
};

/** Applies one `getExport` reply; a missing export (expired or deleted) forgets the slot. */
const applyPoll = (
  res: ApiResult<ExportJobView>,
  slot: string,
  storage: KeyValueStorage,
  { setState, setError }: ExportSetters,
): Effect.Effect<PollStep> => {
  if (res._tag === "Err") {
    setError(res.error);
    if (res.error._tag !== "NotFound") return Effect.succeed("running");
    setState({ _tag: "Idle" });
    return Effect.as(clearExportId(storage, slot), "settled");
  }
  setError(null);
  const next = fromJob(res.value);
  if (next._tag === "Running") return Effect.succeed("running");
  setState(next);
  return next._tag === "Failed"
    ? Effect.as(clearExportId(storage, slot), "settled")
    : Effect.succeed("settled");
};

function useRestoredExport(
  slot: string,
  storage: KeyValueStorage,
  setState: ExportSetters["setState"],
) {
  useEffect(
    () =>
      runFeatureCallback({
        effect: Effect.map(readExportId(storage, slot), (id) =>
          setState(id === null ? { _tag: "Idle" } : { _tag: "Running", id }),
        ),
        onExit: () => undefined,
      }),
    [slot, storage, setState],
  );
}

/** Polls while an export runs; unmount (leaving the screen) interrupts the loop. */
function useExportPolling(params: {
  readonly workspaceId: WorkspaceId;
  readonly exportId: ExportId | null;
  readonly slot: string;
  readonly storage: KeyValueStorage;
  readonly setters: ExportSetters;
}) {
  const { run } = useApi();
  const { workspaceId, exportId, slot, storage, setters } = params;
  useEffect(() => {
    if (exportId === null) return;
    const poll = Effect.flatMap(
      Effect.promise(() =>
        run((api) => api.reports.getExport({ params: { workspaceId, exportId } })),
      ),
      (res) => applyPoll(res, slot, storage, setters),
    );
    const loop = Effect.repeat(poll, {
      schedule: Schedule.spaced(EXPORT_POLL_INTERVAL),
      until: (step) => step === "settled",
    });
    return runFeatureCallback({ effect: loop, onExit: () => undefined });
  }, [run, exportId, slot, storage, setters, workspaceId]);
}

/**
 * One Workspace's async data export: start, poll until ready or failed, then download and share.
 * The running export id lives in persisted key-value storage, so leaving the screen stops polling
 * and returning resumes it. Mount with `key={workspaceId}` so a Workspace switch starts fresh.
 */
function useDataExport(workspaceId: WorkspaceId) {
  const mutate = useRequestMutation(workspaceId);
  const storage = useKeyValueStorage();
  const slot = pendingExportSlot(workspaceId);
  const [state, setState] = useState<ExportState>({ _tag: "Restoring" });
  const [error, setError] = useState<UiError | null>(null);
  const setters = useMemo(() => ({ setState, setError }), []);

  useRestoredExport(slot, storage, setState);
  useExportPolling({
    workspaceId,
    exportId: state._tag === "Running" ? state.id : null,
    slot,
    storage,
    setters,
  });

  const start = useCallback(
    () =>
      runFeatureEffect(
        Effect.gen(function* () {
          setError(null);
          setState({ _tag: "Starting" });
          const res = yield* Effect.promise(() =>
            mutate("Reports.startExport", { workspaceId }, (api, key) =>
              api.reports.startExport({
                params: { workspaceId },
                headers: idempotencyHeaders(key),
              }),
            ),
          );
          if (res._tag === "Err") {
            setError(res.error);
            setState({ _tag: "Idle" });
            return;
          }
          if (res.value.status === "running") yield* writeExportId(storage, slot, res.value.id);
          setState(fromJob(res.value));
        }),
      ),
    [mutate, slot, storage, workspaceId],
  );

  return { state, error, start, slot, storage, ...setters };
}

export function DataExportCard({ workspaceId }: { readonly workspaceId: WorkspaceId }) {
  const { t, text, locale } = useI18n();
  const transfer = useTransfer();
  const overlay = useOverlay();
  const { state, setState, error, setError, start, slot, storage } = useDataExport(workspaceId);

  const download = useCallback(
    (job: ExportJobView) =>
      runFeatureEffect(
        Effect.gen(function* () {
          setError(null);
          setState({ _tag: "Ready", job, downloading: true });
          const req = buildDataExportDownload({ workspaceId, exportId: job.id });
          const dl = yield* Effect.promise(() => transfer.download(req));
          const shared =
            dl._tag === "Err" ? dl : yield* Effect.promise(() => transfer.share(dl.value));
          setState({ _tag: "Ready", job, downloading: false });
          if (shared._tag === "Err") {
            setError(shared.error);
            return;
          }
          yield* clearExportId(storage, slot);
          overlay.toast(t("reports.export.ready"));
        }),
      ),
    [overlay, setError, setState, slot, storage, t, transfer, workspaceId],
  );

  return (
    <Card>
      <Text variant="titleMedium">{t("reports.dataExport.title")}</Text>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("reports.dataExport.hint")}
      </Text>
      {error !== null && <Banner text={text(describeError(error).text)} />}
      {state._tag === "Failed" && <Banner text={t("reports.export.failed")} />}
      {state._tag === "Ready" ? (
        <View className="gap-2">
          {state.job.expiresAt !== null && (
            <Text variant="meta" color="onSurfaceVariant">
              {t("reports.dataExport.expires", {
                date: formatDateTime({ locale, instant: state.job.expiresAt }),
              })}
            </Text>
          )}
          <Button
            kind="tonal"
            icon={Download}
            label={t("reports.dataExport.download")}
            busy={state.downloading}
            onPress={() => {
              download(state.job);
            }}
            testID="report-data-export-download"
          />
        </View>
      ) : (
        <Button
          kind="outlined"
          icon={Archive}
          label={
            state._tag === "Running"
              ? t("reports.dataExport.preparing")
              : t("reports.dataExport.start")
          }
          busy={state._tag === "Running" || state._tag === "Starting"}
          disabled={state._tag === "Restoring"}
          onPress={() => {
            start();
          }}
          testID="report-data-export-start"
        />
      )}
    </Card>
  );
}
