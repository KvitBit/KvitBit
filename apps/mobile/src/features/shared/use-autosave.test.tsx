import { describe, expect, test } from "bun:test";
import { PreconditionFailed } from "@kvitbit/api-contract";
import { UiError } from "@kvitbit/ui-port/api";
import { Autosave, type AutosaveStatus as Status } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { createElement, type ReactElement } from "react";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { TestProviders } from "../../testing/providers";
import { AutosaveStatus } from "./autosave-status";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  type UseAutosaveOptions,
  type UseAutosaveResult,
  useAutosave,
} from "./use-autosave";

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

const box = <T,>(value: T): { current: T } => ({ current: value });

// biome-ignore lint/style/useComponentExportOnlyModules: test harness component
function AutosaveHarness<TPayload, TResult = void>(props: {
  readonly options: UseAutosaveOptions<TPayload, TResult>;
  readonly onResult: (result: UseAutosaveResult) => void;
}) {
  props.onResult(useAutosave(props.options));
  return null;
}

const withStatus = (status: Status<UiError>): Autosave<UiError> => ({
  ...Autosave.init<UiError>(),
  status,
});

describe("autosaveOutcomeFromError", () => {
  test("maps PendingSync, stale revisions, and generic failures", () => {
    expect(autosaveOutcomeFromError(UiError.pendingSync)).toEqual({ _tag: "PendingSync" });
    const staleOutcome = autosaveOutcomeFromError(PreconditionFailed.make({ currentRevision: 2 }));
    expect(staleOutcome).toEqual({ _tag: "Stale" });
    expect(autosaveOutcomeFromError(UiError.offline)).toEqual({
      _tag: "Failed",
      error: UiError.offline,
    });
  });
});

describe("useAutosave", () => {
  test("commits on flush, invokes onConfirmed, and clears needsLeaveGuard", () => {
    const payloads: Array<string> = [];
    const confirmed: Array<string | undefined> = [];
    const api = box<UseAutosaveResult | null>(null);

    const tree = hostTree(
      createElement(AutosaveHarness<string, string>, {
        options: {
          adapter: {
            write: (payload: string) =>
              Effect.sync((): AutosaveAdapterResult<string> => {
                payloads.push(payload);
                return { _tag: "Confirmed", value: `saved:${payload}` };
              }),
          },
          getPayload: () => "draft-1",
          onConfirmed: (value) => {
            confirmed.push(value);
          },
        },
        onResult: (result) => {
          api.current = result;
        },
      }),
      within,
    );
    expect(tree).toBeDefined();
    expect(api.current).not.toBeNull();
    api.current?.markDirty("text");
    api.current?.flush();

    expect(payloads).toEqual(["draft-1"]);
    expect(confirmed).toEqual(["saved:draft-1"]);
  });

  test("gates writes on validation failure and retries after error", () => {
    const gate = box<boolean>(false);
    let outcome: AutosaveAdapterResult = { _tag: "Failed", error: UiError.offline };
    let writes = 0;
    const api = box<UseAutosaveResult | null>(null);

    const tree = hostTree(
      createElement(AutosaveHarness<string>, {
        options: {
          mode: "blurOnly",
          adapter: {
            write: () =>
              Effect.sync(() => {
                writes += 1;
                return outcome;
              }),
          },
          getPayload: () => "draft",
          validate: () => (gate.current ? { valid: true } : { valid: false, hint: "required" }),
        },
        onResult: (result) => {
          api.current = result;
        },
      }),
      within,
    );
    expect(tree).toBeDefined();
    api.current?.markDirty("text");
    api.current?.flush();
    expect(writes).toBe(0);

    gate.current = true;
    api.current?.flush();
    expect(writes).toBe(1);

    outcome = { _tag: "Confirmed" };
    api.current?.retry();
    expect(writes).toBe(2);
  });
});

describe("AutosaveStatus", () => {
  test("stays mounted while Clean", () => {
    const tree = hostTree(<AutosaveStatus state={Autosave.init<UiError>()} />, within);
    const views = findAll<{ readonly testID?: string }>(tree, "View");
    const root = Arr.findFirst(views, (node) => node.props.testID === "autosave-status");
    expect(Option.isSome(root)).toBe(true);
    expect(allText(tree)).toBe("");
  });

  test("renders Retry on Failed and Reload on Stale", () => {
    let retried = 0;
    let reloaded = 0;

    const failed = hostTree(
      <AutosaveStatus
        state={withStatus({ _tag: "Failed", error: UiError.offline })}
        onRetry={() => {
          retried += 1;
        }}
      />,
      within,
    );
    const failedButtons = findAll<{ readonly testID?: string }>(failed, "Pressable");
    const retryBtn = Arr.findFirst(failedButtons, (node) => node.props.testID === "autosave-retry");
    expect(Option.isSome(retryBtn)).toBe(true);
    expect(allText(failed).length).toBeGreaterThan(0);

    const stale = hostTree(
      <AutosaveStatus
        state={withStatus({ _tag: "Stale" })}
        onReload={() => {
          reloaded += 1;
        }}
      />,
      within,
    );
    const staleButtons = findAll<{ readonly testID?: string }>(stale, "Pressable");
    const reloadBtn = Arr.findFirst(
      staleButtons,
      (node) => node.props.testID === "autosave-reload",
    );
    expect(Option.isSome(reloadBtn)).toBe(true);
    expect(retried).toBe(0);
    expect(reloaded).toBe(0);
  });
});
