import { describe, expect, test } from "bun:test";
import { ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import type { Intent, LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiContext, type ApiRunner } from "../../runtime/api-runtime";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { eventually } from "../../testing/eventually";
import { TestProviders } from "../../testing/providers";
import { type RecordedOverlay, recordedOverlay } from "../../testing/recorded-overlay";
import { DiscardReminder } from "./discard-reminder";
import { PendingRecordRow } from "./pending-records";
import type { PendingRecord } from "./use-pending-records";

const WS = WorkspaceId.make("01937c7a-0000-7000-8000-000000000099");
const TARGET_ID = ContactId.make("01937c7a-0000-7000-8000-0000000000aa");
const USER = "pending-records-user";

const makeIntent = (
  state: Intent["state"],
  scope: Intent["scope"] = { _tag: "Workspace", workspaceId: WS, userId: USER },
): Intent => ({
  id: "intent-1",
  kind: "expenses.record",
  scope,
  aggregate: `expense:${TARGET_ID}`,
  target: { _tag: "Server", id: TARGET_ID },
  requestKey: "req-1",
  expectedRevision: null,
  payload: { supplierName: "Acme" },
  attempts: 1,
  firstSentAt: 1,
  createdAt: 1,
  seq: 1,
  state,
});

const makePendingRecord = (head: Intent): PendingRecord => ({
  head,
  latest: head,
});

const makeRunner = (overrides: Partial<LocalStoreService>) => {
  const base = makeSessionApiRunner({
    origin: "http://127.0.0.1:1",
    credentials: sessionCookie,
    acceptLanguage: () => "en",
    userId: USER,
  });
  const runner: ApiRunner = {
    ...base,
    store: (call) => base.store((store) => call({ ...store, ...overrides })),
  };
  return { base, runner };
};

const renderTree = (runner: ApiRunner, overlay: RecordedOverlay, node: React.ReactNode) =>
  hostTree(
    <ApiContext.Provider value={runner}>
      <TestProviders overlay={overlay}>{node}</TestProviders>
    </ApiContext.Provider>,
  );

const buttonByLabel = (tree: React.ReactNode, label: string) =>
  Arr.findFirst(
    findAll<{ readonly onPress?: () => void }>(tree, "Pressable"),
    (node) => allText(node) === label,
  );

const waitUntil = (check: () => boolean) => Effect.runPromise(eventually(check));

describe("DiscardReminder", () => {
  test("cancels without discarding, discards on confirmation, and toasts errors", async () => {
    const calls: Array<{ readonly id: string; readonly key: string | undefined }> = [];
    let shouldFail = false;
    const { base, runner } = makeRunner({
      discard: (_scope, id, key) => {
        calls.push({ id, key });
        return shouldFail ? Effect.fail(UiError.offline) : Effect.void;
      },
    });
    const overlay = recordedOverlay();
    try {
      const tree = renderTree(
        runner,
        overlay,
        <DiscardReminder workspaceId={WS} row={{ intentId: "intent-1", requestKey: "req-1" }} />,
      );
      const discardButton = Option.getOrThrow(buttonByLabel(tree, "Discard"));
      await base.activate();

      overlay.answer = false;
      discardButton.props.onPress?.();
      await Effect.runPromise(Effect.sleep("10 millis"));
      expect(calls).toEqual([]);

      overlay.answer = true;
      discardButton.props.onPress?.();
      await waitUntil(() => calls.length === 1);
      expect(calls).toEqual([{ id: "intent-1", key: "req-1" }]);
      expect(overlay.toasts).toEqual([]);

      shouldFail = true;
      discardButton.props.onPress?.();
      await waitUntil(() => overlay.toasts.length === 1);
      expect(calls).toHaveLength(2);
    } finally {
      await base.dispose();
    }
  });
});

describe("PendingRecordRow", () => {
  test("opens, retries, confirms discard, and toasts store failures", async () => {
    const discards: string[] = [];
    const resolves: string[] = [];
    let failDiscard = false;
    let failResolve = false;
    const { base, runner } = makeRunner({
      discard: (_scope, id) => {
        discards.push(id);
        return failDiscard ? Effect.fail(UiError.offline) : Effect.void;
      },
      resolve: (_scope, id) => {
        resolves.push(id);
        return failResolve ? Effect.fail(UiError.offline) : Effect.void;
      },
    });
    const overlay = recordedOverlay();
    let opened = 0;
    try {
      const blocked = makePendingRecord(
        makeIntent({ _tag: "Blocked", reason: "rejected", status: 422, code: null }),
      );
      const tree = renderTree(
        runner,
        overlay,
        <PendingRecordRow
          record={blocked}
          title="Acme invoice"
          onOpen={() => {
            opened += 1;
          }}
        />,
      );

      Option.getOrThrow(buttonByLabel(tree, "Edit")).props.onPress?.();
      expect(opened).toBe(1);

      const retryButton = Option.getOrThrow(buttonByLabel(tree, "Try again"));
      retryButton.props.onPress?.();
      await waitUntil(() => resolves.length === 1);
      expect(resolves).toEqual(["intent-1"]);

      failResolve = true;
      retryButton.props.onPress?.();
      await waitUntil(() => overlay.toasts.length === 1);

      const discardButton = Option.getOrThrow(buttonByLabel(tree, "Discard"));
      overlay.answer = false;
      discardButton.props.onPress?.();
      await Effect.runPromise(Effect.sleep("10 millis"));
      expect(discards).toEqual([]);

      overlay.answer = true;
      discardButton.props.onPress?.();
      await waitUntil(() => discards.length === 1);
      expect(discards).toEqual(["intent-1"]);

      failDiscard = true;
      discardButton.props.onPress?.();
      await waitUntil(() => overlay.toasts.length === 2);

      // Account-scoped intents are ignored safely and InFlight hides Discard.
      const accountRecord = makePendingRecord(
        makeIntent(
          { _tag: "Blocked", reason: "rejected", status: 422, code: null },
          { _tag: "Account", userId: USER },
        ),
      );
      const accountTree = renderTree(
        runner,
        overlay,
        <PendingRecordRow record={accountRecord} title="Account item" />,
      );
      Option.getOrThrow(buttonByLabel(accountTree, "Try again")).props.onPress?.();
      await Effect.runPromise(Effect.sleep("10 millis"));
      expect(resolves).toHaveLength(2);

      const inFlight = makePendingRecord(makeIntent({ _tag: "InFlight", since: 1 }));
      const inFlightTree = renderTree(
        runner,
        overlay,
        <PendingRecordRow record={inFlight} title="Sending item" />,
      );
      expect(Option.isNone(buttonByLabel(inFlightTree, "Discard"))).toBe(true);
    } finally {
      await base.dispose();
    }
  });
});
