/** The member's per-Workspace notification overrides (ADR-0011). */
import type {
  WorkspaceNotificationPreferences,
  WorkspaceNotificationPreferencesPatch,
} from "@kvitbit/api-contract";
import type { NotificationChannel, WorkspaceId } from "@kvitbit/domain/contract";
import type { ApiResult, UiError } from "@kvitbit/ui-port/api";
import { message } from "@kvitbit/ui-port/i18n";
import type { Written } from "@kvitbit/ui-port/local";
import {
  type OverrideCell,
  type OverrideIntent,
  type OverrideRow,
  overrideResetPatch,
  overrideRows,
  overrideTogglePatch,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useEffect, useRef, useState } from "react";
import { type ApiRunner, editorWrite, useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../shared/ui-effect";

type Patch = typeof WorkspaceNotificationPreferencesPatch.Type;
type WriteResult = ApiResult<
  Extract<
    Written<"workspaceNotifications.updatePreferences">,
    { readonly _tag: "Confirmed" | "Queued" }
  >
>;

interface WorkspaceOverridesProps {
  readonly workspaceId: WorkspaceId;
  readonly loaded: ReadonlyArray<OverrideRow>;
  readonly confirmWrite?: () => void;
  readonly channels: ReadonlyArray<NotificationChannel>;
}

export function useWorkspaceOverrides(props: WorkspaceOverridesProps) {
  const api = useApi();
  const { workspaceId } = props;
  const [rows, setRows] = useState(props.loaded);
  const [error, setError] = useState<UiError | null>(null);
  const pendingRef = useRef(0);
  const cellSeqRef = useRef(new Map<string, number>());
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const updateRows = useCallback((next: ReadonlyArray<OverrideRow>) => {
    rowsRef.current = next;
    setRows(next);
  }, []);

  useWorkspaceOverrideSync({
    workspaceId,
    loaded: props.loaded,
    pendingRef,
    cellSeqRef,
    updateRows,
  });

  const send = useCallback(
    (intent: OverrideIntent, payload: Patch, optimistic: OverrideCell, previous: OverrideCell) => {
      dispatchWorkspaceOverride({
        api,
        workspaceId,
        intent,
        payload,
        optimistic,
        previous,
        pendingRef,
        cellSeqRef,
        latestPropsRef,
        rowsRef,
        updateRows,
        setError,
      });
    },
    [api, workspaceId, updateRows],
  );

  const toggle = (intent: OverrideIntent, enabled: boolean) => {
    const previous = findCell(rowsRef.current, intent);
    if (previous === undefined) return;
    Option.map(overrideTogglePatch({ rows: rowsRef.current, ...intent, enabled }), (payload) =>
      send(intent, payload, optimisticToggledCell(previous, enabled), previous),
    );
  };

  const reset = (intent: OverrideIntent) => {
    const previous = findCell(rowsRef.current, intent);
    if (previous === undefined) return;
    const loadedCell = findCell(latestPropsRef.current.loaded, intent);
    Option.map(overrideResetPatch({ rows: rowsRef.current, ...intent }), (payload) =>
      send(intent, payload, optimisticResetCell(previous, loadedCell), previous),
    );
  };

  return { rows, error, toggle, reset };
}

function useWorkspaceOverrideSync(input: {
  readonly workspaceId: WorkspaceId;
  readonly loaded: ReadonlyArray<OverrideRow>;
  readonly pendingRef: { current: number };
  readonly cellSeqRef: { readonly current: Map<string, number> };
  readonly updateRows: (next: ReadonlyArray<OverrideRow>) => void;
}) {
  const { workspaceId, loaded, pendingRef, cellSeqRef, updateRows } = input;
  const lastWorkspaceRef = useRef(workspaceId);
  useEffect(() => {
    if (lastWorkspaceRef.current !== workspaceId) {
      lastWorkspaceRef.current = workspaceId;
      pendingRef.current = 0;
      cellSeqRef.current.clear();
      updateRows(loaded);
      return;
    }
    if (pendingRef.current === 0) updateRows(loaded);
  }, [workspaceId, loaded, pendingRef, cellSeqRef, updateRows]);
}

function dispatchWorkspaceOverride(input: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly intent: OverrideIntent;
  readonly payload: Patch;
  readonly optimistic: OverrideCell;
  readonly previous: OverrideCell;
  readonly pendingRef: { current: number };
  readonly cellSeqRef: { readonly current: Map<string, number> };
  readonly latestPropsRef: { readonly current: WorkspaceOverridesProps };
  readonly rowsRef: { readonly current: ReadonlyArray<OverrideRow> };
  readonly updateRows: (next: ReadonlyArray<OverrideRow>) => void;
  readonly setError: (error: UiError | null) => void;
}) {
  const key = cellKey(input.intent);
  const seq = (input.cellSeqRef.current.get(key) ?? 0) + 1;
  input.cellSeqRef.current.set(key, seq);
  input.pendingRef.current += 1;
  input.updateRows(replaceCell(input.rowsRef.current, input.intent, input.optimistic));
  input.setError(null);
  writeWorkspaceOverride(input.api, input.workspaceId, input.payload).pipe(
    Effect.tap((result) =>
      Effect.sync(() => {
        if (input.latestPropsRef.current.workspaceId !== input.workspaceId) return;
        input.pendingRef.current = Math.max(0, input.pendingRef.current - 1);
        settleWorkspaceOverride({
          result,
          intent: input.intent,
          previous: input.previous,
          isLatestForCell: input.cellSeqRef.current.get(key) === seq,
          hasPending: input.pendingRef.current > 0,
          currentRows: input.rowsRef.current,
          latestProps: input.latestPropsRef.current,
          updateRows: input.updateRows,
          setError: input.setError,
        });
      }),
    ),
    forkFeatureEffect,
  );
}

function writeWorkspaceOverride(api: ApiRunner, workspaceId: WorkspaceId, payload: Patch) {
  return Effect.promise(() =>
    api.store((store) =>
      store
        .write("workspaceNotifications.updatePreferences", { workspaceId, payload })
        .pipe(Effect.flatMap(editorWrite({ store, scope: { _tag: "Workspace", workspaceId } }))),
    ),
  );
}

function settleWorkspaceOverride(input: {
  readonly result: WriteResult;
  readonly intent: OverrideIntent;
  readonly previous: OverrideCell;
  readonly isLatestForCell: boolean;
  readonly hasPending: boolean;
  readonly currentRows: ReadonlyArray<OverrideRow>;
  readonly latestProps: WorkspaceOverridesProps;
  readonly updateRows: (next: ReadonlyArray<OverrideRow>) => void;
  readonly setError: (error: UiError | null) => void;
}) {
  const { result } = input;
  if (result._tag !== "Ok") {
    if (input.isLatestForCell) {
      input.updateRows(replaceCell(input.currentRows, input.intent, input.previous));
    }
    input.setError(result.error);
    return;
  }
  if (result.value._tag !== "Confirmed") return;
  input.latestProps.confirmWrite?.();
  if (input.hasPending) return;
  adoptServerOverrides(result.value.value, input.latestProps.channels, input.updateRows);
}

function adoptServerOverrides(
  prefs: typeof WorkspaceNotificationPreferences.Type,
  channels: ReadonlyArray<NotificationChannel>,
  updateRows: (next: ReadonlyArray<OverrideRow>) => void,
) {
  updateRows(overrideRows({ prefs, channels }));
}

function cellKey({ topic, channel }: OverrideIntent): string {
  return `${topic}:${channel}`;
}

function findCell(
  rows: ReadonlyArray<OverrideRow>,
  { topic, channel }: OverrideIntent,
): OverrideCell | undefined {
  return Arr.findFirst(rows, (row) => row.topic === topic).pipe(
    Option.flatMap((row) => Arr.findFirst(row.cells, (cell) => cell.channel === channel)),
    Option.getOrUndefined,
  );
}

function replaceCell(
  rows: ReadonlyArray<OverrideRow>,
  intent: OverrideIntent,
  next: OverrideCell,
): ReadonlyArray<OverrideRow> {
  return Arr.map(rows, (row) =>
    row.topic !== intent.topic
      ? row
      : {
          ...row,
          cells: Arr.map(row.cells, (cell) => (cell.channel === intent.channel ? next : cell)),
        },
  );
}

function optimisticToggledCell(cell: OverrideCell, enabled: boolean): OverrideCell {
  return {
    ...cell,
    enabled,
    inherited: false,
    source: message("workspace.notifications.overridden"),
  };
}

function optimisticResetCell(
  cell: OverrideCell,
  loadedCell: OverrideCell | undefined,
): OverrideCell {
  return {
    ...cell,
    enabled: loadedCell?.inherited === true ? loadedCell.enabled : cell.enabled,
    inherited: true,
    source: message("workspace.notifications.inherited"),
  };
}
