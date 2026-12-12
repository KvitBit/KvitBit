import { describeError, fromExit, type UiError } from "@kvitbit/ui-port/api";
import {
  Autosave,
  type AutosaveDirective,
  type AutosaveGate,
  type AutosaveInput,
  type AutosaveMode,
  type AutosavePendingRow,
  type AutosaveStep,
  type AutosaveWriteOutcome,
} from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { useEffect, useRef, useState } from "react";
import { runFeatureCallback } from "../ui-effect";

export type AutosaveAdapterResult<TResult = void> =
  | { readonly _tag: "Confirmed"; readonly value?: TResult | undefined }
  | { readonly _tag: "Queued"; readonly intentId?: string | undefined }
  | { readonly _tag: "PendingSync" }
  | { readonly _tag: "Stale" }
  | { readonly _tag: "Failed"; readonly error: UiError };

/**
 * Transport boundary for mobile autosave. Screens pass a `WriteAdapter` so switching from direct
 * HTTP to `LocalStore` only swaps the adapter, not the screen.
 */
export interface WriteAdapter<TPayload, TResult = void> {
  /** Check ownership when publishing editor feedback, including after asynchronous work. */
  readonly write: (
    payload: TPayload,
    isCurrent: () => boolean,
  ) => Effect.Effect<AutosaveAdapterResult<TResult>>;
}

export const whileCurrent =
  (isCurrent: () => boolean) =>
  <A>(publish: (value: A) => void) =>
  (value: A) => {
    if (isCurrent()) publish(value);
  };

/** A list can outlive its editor, but a detached save must not reload an unmounted list. */
export function useAutosaveRefresh(reload: () => void) {
  const mounted = useRef<boolean>(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return () => {
    if (mounted.current) reload();
  };
}

export interface AutosaveValidation {
  readonly valid: boolean;
  readonly hint?: string | undefined;
}

export interface UseAutosaveOptions<TPayload, TResult = void> {
  readonly mode?: AutosaveMode | undefined;
  readonly adapter: WriteAdapter<TPayload, TResult>;
  readonly getPayload: () => TPayload;
  readonly validate?: ((mounted: boolean) => AutosaveValidation) | undefined;
  readonly pending?: ReadonlyArray<AutosavePendingRow> | undefined;
  /** Advance write metadata (refs only), even after unmount, before reading a trailing payload. */
  readonly onAcknowledged?: ((value: TResult) => void) | undefined;
  /** Publish the result to the mounted editor. */
  readonly onConfirmed?: ((value: TResult | undefined) => void) | undefined;
}

export interface UseAutosaveResult {
  readonly state: Autosave<UiError>;
  readonly markDirty: (input?: AutosaveInput) => void;
  readonly commitNow: () => void;
  readonly flush: () => void;
  readonly retry: () => void;
  readonly markReloaded: () => void;
  readonly recordIntent: (intentId: string) => void;
  readonly needsLeaveGuard: boolean;
}

interface Controller<TPayload, TResult> {
  state: Autosave<UiError>;
  options: UseAutosaveOptions<TPayload, TResult>;
  cancelTimer: (() => void) | null;
  unmountGate: AutosaveGate | null;
  readonly setState: (next: Autosave<UiError>) => void;
}

const VALID: AutosaveValidation = { valid: true };
const EMPTY_PENDING: ReadonlyArray<AutosavePendingRow> = [];

/** Maps a `UiError` to the autosave machine's write outcome. */
export const autosaveOutcomeFromError = (error: UiError): AutosaveWriteOutcome<UiError> => {
  if (error._tag === "PendingSync") return { _tag: "PendingSync" };
  return describeError(error).staleRevision ? { _tag: "Stale" } : { _tag: "Failed", error };
};

export function useAutosave<TPayload, TResult = void>(
  options: UseAutosaveOptions<TPayload, TResult>,
): UseAutosaveResult {
  const [state, setState] = useState<Autosave<UiError>>(() => Autosave.init(options.mode));
  const ctrlRef = useRef<Controller<TPayload, TResult> | null>(null);
  if (ctrlRef.current === null) {
    ctrlRef.current = { state, options, cancelTimer: null, unmountGate: null, setState };
  }
  ctrlRef.current.options = options;

  const actionsRef = useRef<Omit<UseAutosaveResult, "state" | "needsLeaveGuard"> | null>(null);
  if (actionsRef.current === null) {
    actionsRef.current = buildActions(ctrlRef.current);
  }

  useEffect(() => {
    if (options.pending === undefined || ctrlRef.current === null) return;
    applyStep(
      ctrlRef.current,
      Autosave.pendingChanged(ctrlRef.current.state, readGate(ctrlRef.current)),
    );
  }, [options.pending]);

  useEffect(() => {
    const ctrl = ctrlRef.current;
    if (ctrl === null) return;
    ctrl.unmountGate = null;
    return () => unmountFlush(ctrl);
  }, []);

  return {
    state,
    ...actionsRef.current,
    needsLeaveGuard: Autosave.needsLeaveGuard(state),
  };
}

const buildActions = <TPayload, TResult>(
  ctrl: Controller<TPayload, TResult>,
): Omit<UseAutosaveResult, "state" | "needsLeaveGuard"> => ({
  markDirty: (input = "text") => applyStep(ctrl, Autosave.edit(ctrl.state, input)),
  flush: () => {
    clearTimer(ctrl);
    applyStep(ctrl, Autosave.flush(ctrl.state, readGate(ctrl)));
  },
  commitNow: () => {
    clearTimer(ctrl);
    const edited = Autosave.edit(ctrl.state, "discrete").state;
    applyStep(ctrl, Autosave.flush(edited, readGate(ctrl)));
  },
  retry: () => {
    clearTimer(ctrl);
    applyStep(ctrl, Autosave.retry(ctrl.state, readGate(ctrl)));
  },
  markReloaded: () => {
    clearTimer(ctrl);
    setMachineState(ctrl, Autosave.reloaded(ctrl.state));
  },
  recordIntent: (intentId) => setMachineState(ctrl, Autosave.recordIntent(ctrl.state, intentId)),
});

const unmountFlush = <TPayload, TResult>(ctrl: Controller<TPayload, TResult>) => {
  clearTimer(ctrl);
  ctrl.unmountGate = readGate(ctrl, false);
  applyStep(ctrl, Autosave.flush(ctrl.state, ctrl.unmountGate));
};

const applyStep = <TPayload, TResult>(
  ctrl: Controller<TPayload, TResult>,
  step: AutosaveStep<UiError>,
) => {
  setMachineState(ctrl, step.state);
  runDirective(ctrl, step.directive);
};

const runDirective = <TPayload, TResult>(
  ctrl: Controller<TPayload, TResult>,
  directive: AutosaveDirective,
) => {
  if (directive._tag === "Schedule") {
    scheduleDue(ctrl, directive.seq, directive.delayMs);
    return;
  }
  if (directive._tag === "Write") {
    clearTimer(ctrl);
    runWrite(ctrl, directive.seq);
  }
};

const scheduleDue = <TPayload, TResult>(
  ctrl: Controller<TPayload, TResult>,
  seq: number,
  delayMs: number,
) => {
  clearTimer(ctrl);
  ctrl.cancelTimer = runFeatureCallback({
    effect: Effect.sleep(delayMs),
    onExit: (exit) => {
      ctrl.cancelTimer = null;
      if (Exit.isSuccess(exit) && ctrl.unmountGate === null) {
        applyStep(ctrl, Autosave.due(ctrl.state, seq, readGate(ctrl)));
      }
    },
  });
};

const runWrite = <TPayload, TResult>(ctrl: Controller<TPayload, TResult>, seq: number) => {
  const payload = ctrl.options.getPayload();
  runFeatureCallback({
    effect: ctrl.options.adapter.write(payload, () => {
      const { status } = ctrl.state;
      return ctrl.unmountGate === null && status._tag === "Saving" && status.seq === seq;
    }),
    onExit: (exit) => {
      const { status } = ctrl.state;
      if (status._tag !== "Saving" || status.seq !== seq) return;
      const settled = settleFromExit(exit, (value) => {
        if (value !== undefined) ctrl.options.onAcknowledged?.(value);
        if (ctrl.unmountGate === null) ctrl.options.onConfirmed?.(value);
      });
      applyStep(
        ctrl,
        Autosave.settle(ctrl.state, seq, settled, ctrl.unmountGate ?? readGate(ctrl)),
      );
    },
  });
};

const setMachineState = <TPayload, TResult>(
  ctrl: Controller<TPayload, TResult>,
  next: Autosave<UiError>,
) => {
  ctrl.state = next;
  if (ctrl.unmountGate === null) ctrl.setState(next);
};

const clearTimer = <TPayload, TResult>(ctrl: Controller<TPayload, TResult>) => {
  if (ctrl.cancelTimer === null) return;
  ctrl.cancelTimer();
  ctrl.cancelTimer = null;
};

const readGate = <TPayload, TResult>(
  ctrl: Controller<TPayload, TResult>,
  mounted = true,
): AutosaveGate => {
  const validation = ctrl.options.validate !== undefined ? ctrl.options.validate(mounted) : VALID;
  return {
    valid: validation.valid,
    hint: validation.hint,
    pending: ctrl.options.pending ?? EMPTY_PENDING,
  };
};

const settleFromExit = <TResult>(
  exit: Exit.Exit<AutosaveAdapterResult<TResult>, unknown>,
  onConfirmed: (value: TResult | undefined) => void,
): AutosaveWriteOutcome<UiError> => {
  if (Exit.isFailure(exit)) {
    const error = fromExit(exit).pipe(Option.getOrUndefined);
    return error === undefined
      ? { _tag: "Failed", error: { _tag: "Offline" } }
      : autosaveOutcomeFromError(error);
  }
  const result = exit.value;
  if (result._tag === "Confirmed") {
    onConfirmed(result.value);
    return { _tag: "Confirmed" };
  }
  return result;
};
